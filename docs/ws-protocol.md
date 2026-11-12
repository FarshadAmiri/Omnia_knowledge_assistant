# NEXUS WebSocket Execution Protocol (v1)

Endpoint: `GET /ws/executions/{execution_id}?token=<access_token>&last_seq=0`
(served behind nginx at `/ws/executions/{execution_id}`).

- Auth via `token` query parameter (JWT access token). Close codes: `4401` unauthorized, `4403` forbidden, `4404` not found.
- Every server message is a versioned envelope:

```json
{
  "v": 1,
  "type": "response.token",
  "execution_id": "uuid",
  "seq": 42,
  "ts": "2026-11-08T12:00:00.123456Z",
  "data": { "content": "The relevant findings..." }
}
```

- `seq` is a per-execution monotonically increasing integer (persisted in PostgreSQL and mirrored in a Redis stream).
- **Reconnect/replay**: pass `last_seq=N`; the server first replays all persisted events with `seq > N`, then switches to live delivery. Clients must track the max `seq` received and de-duplicate.
- **Keepalive**: client may send `{"type":"ping"}` → server replies `{"type":"pong","ts":"..."}` (no seq). Server sends protocol-level pings too.
- **Cancel**: client may send `{"type":"cancel"}` — equivalent to `POST /executions/{id}/cancel`.
- WebSocket disconnect NEVER cancels the underlying agent execution.

## Server → Client event types

| type | data | notes |
|---|---|---|
| `execution.started` | `{}` | worker picked up the execution |
| `execution.status` | `{status}` | status transitions (queued→running→completed/failed/cancelled) |
| `agent.status` | `{stage, message}` | stage: `understanding` \| `planning` \| `retrieval` \| `tools` \| `evaluation` \| `generation` \| `validation` \| `finalizing` |
| `query.classified` | `{intent, complexity, reasoning, decomposed}` | intent: `chitchat` \| `rag` \| `web_research` \| `hybrid` \| `data_analysis`; complexity: `simple` \| `moderate` \| `complex` |
| `plan.created` | `{steps: [{id, type, description, query?, kb_ids?}]}` | type: `rag_retrieval` \| `web_search` \| `web_fetch` \| `tool` \| `analysis` |
| `retrieval.started` | `{stage_id, query, kb_ids, mode}` | |
| `retrieval.completed` | `{stage_id, sources_count, duration_ms}` | |
| `tool.started` | `{tool_call_id, tool, arguments}` | |
| `tool.completed` | `{tool_call_id, tool, ok, duration_ms, summary}` | summary is a short text preview |
| `crew.started` | `{crew, agents}` | CrewAI deep-research crew spawned |
| `crew.progress` | `{agent, message}` | |
| `crew.completed` | `{summary, duration_ms}` | |
| `evidence.evaluated` | `{sufficient, reasoning, gaps, iteration}` | |
| `cache.checked` | `{hit, similarity?, threshold?, cached_at?, query?}` | semantic cache lookup result |
| `clarification.requested` | `{question, reason, encounter, max, can_stop_asking}` | execution pauses (status `waiting_input`) |
| `clarification.answered` | `{count, last_answer, stop_asking}` | execution resumed after user answer |
| `clarification.skipped` | `{reason, encounter}` | HITL budget exhausted |
| `execution.waiting_input` | `{question, reason, encounter, max, can_stop_asking}` | non-terminal — execution parked |
| `usage.updated` | `{prompt_tokens, completion_tokens, total_tokens}` | cumulative per execution |
| `response.started` | `{}` | token streaming begins |
| `response.token` | `{content}` | delta text chunk |
| `response.completed` | `{message_id}` | assistant message persisted |
| `citations.resolved` | `{citations: Citation[]}` | Citation shape per api-contract.md |
| `execution.completed` | `{message_id}` | terminal |
| `execution.failed` | `{error}` | terminal |
| `execution.cancelled` | `{}` | terminal |
| `error` | `{message, recoverable}` | non-terminal operational error |

Terminal events (`execution.completed|failed|cancelled`) are the last events with a `seq`; after receiving one, the client closes the socket.

## Client → Server messages

```json
{ "type": "ping" }
{ "type": "cancel" }
```

Answering a clarification goes through REST (`POST /executions/{id}/clarify`), which re-queues the
execution; the socket stays connected and receives the resumed events.

## Ordering guarantees

Events for one execution are emitted from a single worker sequentially → `seq` order == processing order.
Redis stream `events:execution:{id}` (maxlen ~2000) mirrors the persisted Postgres rows for fast replay.
