# NEXUS API Contract — Addendum v2 (frontend integration)

This extends `docs/api-contract.md`. Everything else stays identical.

## ConversationConfig (extended)

```ts
type RetrievalConfig = {
  mode: "dense" | "sparse" | "hybrid";
  knowledge_base_ids: string[];
  document_ids: string[];          // NEW — optional pinning to specific documents (must belong to selected KBs)
  top_k: number;                   // 1..50
  similarity_threshold: number;    // 0..1
  hybrid_alpha: number;            // 0..1
  reranking_enabled: boolean;
  final_top_k: number;             // 1..20 (<= top_k)
  query_expansion: boolean;        // NEW — LLM sub-query expansion
  rag_fusion: boolean;             // NEW — retrieve per sub-query + cross-query RRF fusion (implies expansion)
};
type AgentsConfig = { dynamic_routing: boolean; query_decomposition: boolean; allow_crew_research: boolean; max_iterations: number; max_parallel_tasks: number };
type HumanInTheLoopConfig = { enabled: boolean; max_clarifications: number | null; allow_stop_asking: boolean }; // NEW — null max = unlimited
type CacheConfig = { semantic_enabled: boolean; similarity_threshold: number };  // NEW
type ToolsConfig = { web_search_enabled: boolean; web_fetch_enabled: boolean; calculator_enabled: boolean; datetime_enabled: boolean; spreadsheet_enabled: boolean };
type GenerationConfig = { model_profile: string; temperature: number; max_output_tokens: number; citation_required: boolean; response_style: "concise" | "balanced" | "detailed" };
type ConversationConfig = { retrieval; agents; human_in_the_loop; cache; tools; generation };  // NEW sections
```

`PUT /conversations/{id}/configuration` takes the bare `ConversationConfig` object (unchanged shape).

## New execution statuses & events

- `Execution.status` gains **`waiting_input`** (human-in-the-loop pause).
- New WS events (envelope unchanged): `cache.checked` `{hit, similarity?, threshold?, cached_at?, query?}`,
  `clarification.requested` `{question, reason, encounter, max, can_stop_asking}`,
  `clarification.answered` `{count, last_answer, stop_asking}`, `clarification.skipped` `{reason, encounter}`,
  `execution.waiting_input` (non-terminal, execution parked).
- `retrieval.started` now carries `query_expansion`, `rag_fusion`, `pinned_document_ids`; `retrieval.completed` carries `fused`, `queries_used`.

## New endpoints

### Human-in-the-loop answer

```
POST /executions/{id}/clarify    {answer: string, stop_asking?: boolean}
→ 200 Execution (status becomes "queued"; a new agent job resumes it)
→ 409 if the execution is not waiting_input
```

### Execution trace (structured, UI-ready)

```
GET /executions/{id}/trace →
{
  execution: {id, status, error_message, token_usage, started_at, completed_at},
  configuration: ConversationConfig,          // frozen snapshot
  agent_state: {clarifications, stop_asking}, // minus pending
  classification: {intent, complexity, reasoning, decomposed} | null,
  plan: [{id, type, description, query?, kb_ids?}] | null,
  stages: [                                    // ordered operational stages
    {type: "retrieval", stage_id, query, kb_ids, mode, query_expansion, rag_fusion,
     pinned_document_ids, sources_count?, duration_ms?, reranked?, fused?, queries_used?},
    {type: "tool", tool_call_id, tool, arguments, ok?, duration_ms?, summary?},
    {type: "crew", agents, events: [{type, data}]},
    {type: "evidence_evaluation", sufficient, reasoning, gaps, iteration},
    {type: "cache", hit, similarity?, threshold?},
    {type: "clarification", direction: "requested|answered|skipped", ...}
  ],
  evidence: [{document_filename, page_number, excerpt, retrieval_score, rerank_score}],
  validation: {any_cited, all_valid, invalid_citations, citations_resolved} | null,
  cache: {hit, ...} | null,
  clarifications: [{question, answer?, status}],
  timings: {retrieval_ms, tools_ms, events_count},
  usage: {prompt_tokens, completion_tokens, total_tokens},
  timeline: [{seq, type, ts, data}]            // raw ordered events
}
```

### Documents — incremental indexing (replace file)

```
POST /documents/{id}/replace   multipart/form-data: file
→ 201 {document}   // version N+1 created, re-queued for ingestion
```

### Admin — user management (platform_admin only)

```
POST   /admin/users                      {email, password, full_name, is_platform_admin?} → 201 User
PATCH  /admin/users/{id}                 {full_name?, is_active?, password?, is_platform_admin?} → 200 User
PATCH  /admin/users/{id}/org-role        {organization_id, role} → 200 {user_id, organization_id, role}
```
(password reset revokes all refresh tokens; org-role requires platform admin or that org's org_admin)

### Break-glass admin bootstrap (public, pre-auth)

```
POST /auth/setup-admin   {setup_token, email, password, full_name} → 201 AuthSession
```
Only when `ADMIN_SETUP_TOKEN` is set in the API environment; constant-time compare; rate-limited (5/min); audit-logged.

### Admin — RAG pipeline evaluation (platform_admin only)

```
POST /admin/evaluations/runs
  {kb_id, num_questions: 2..12, settings: RetrievalConfig, include_generation: boolean, judge?: {base_url, model, api_key?}}
  → 202 {run_id, dataset_id, status: "running"}

GET /admin/evaluations/runs?limit=  →
  [{id, dataset_name, kb_ids, mode, top_k, status, question_count, recall_at_k, mrr, ndcg_at_k, created_by, created_at}]

GET /admin/evaluations/runs/{id} →
  {id, dataset_name, status, mode, top_k, created_by, created_at,
   results: {
     question_count,
     retrieval: {recall_at_k, precision_at_k, mrr, ndcg_at_k, note},
     speed: {retrieval_ms_mean, retrieval_ms_p50, retrieval_ms_p95},
     inference_quality: {faithfulness_mean?, relevance_mean?, scored_answers?, note} | {note},
     per_question: [{question, difficulty, type, expected_doc, keywords, hit, recall, mrr, ndcg, precision,
                     retrieval_ms, queries_used, fused, top_sources, answer_excerpt?, answer_ms?,
                     judge?: {faithfulness, relevance, rationale, model}, judge_error?, generation_error?}]
   }}
```
Poll `GET /runs/{id}` while `status === "running"`.

## Citations (extended)

`Citation` may now include `url` + `type: "web"` entries for web-search evidence (`document_id`/`chunk_id` are `""` for those).

## UI notes for the trace modal

Show in professional layered order: **Configuration snapshot** → **Classification & plan** → **stages timeline** (cache / retrieval legs incl. fused queries per collection / tool calls with arguments & durations / crew progress / clarifications / evidence evaluation) → **Evidence table** (filenames, pages, scores) → **Validation results** → **Token usage & timings**. Include a raw-timeline collapsible. The user must be able to see WHICH collection every retrieval hit and which queries the fusion produced.


## Addendum 3 — org member creation (org-admin user management)

`POST /organizations/{id}/members` now accepts:
```json
{ "email": "...", "role": "member", "create_account": true, "full_name": "...", "password": "..." }
```
When `create_account` is true and the email is unknown, the account is created (password required,
strength-checked) and added to the organization in one transaction — this is how org admins create
users for their org without platform-admin rights.

Evaluation endpoints: accessible to platform admins AND org admins (scoped to their tenants' collections).


## Addendum 4 — memories, incognito, context management

- `Conversation` gains `incognito: boolean` (create body + `PATCH /conversations/{id}` `{incognito}`).
  Incognito conversations: no summaries, no memory extraction, no title learning.
- New endpoints (own memories only):
  - `GET /memories?q=&page=` → `{items: [{id, content, source: "extracted"|"manual", conversation_id, created_at, updated_at}], total, page, page_size}`
  - `PATCH /memories/{id}` `{content}` → updated (source becomes "manual")
  - `DELETE /memories/{id}` → 204
- Context management (backend-only, document in UI copy): rolling summary (hierarchical) of older
  messages + verbatim buffer of recent messages + durable user memories inform new answers.
  Maintenance runs on a low-priority queue (never blocks queries).
- Orchestrator: response style drives web-research effort (concise=1 search, balanced=2+1 refinement,
  detailed=3+2 refinements, hard-capped). RAG fusion toggle now implies query expansion AND
  decomposition (single user-facing option).
