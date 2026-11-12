# NEXUS Agent Workflow

## Design philosophy

**Deterministic-first orchestration.** LangGraph owns state transitions; PydanticAI provides
typed, validated decisions; CrewAI handles only genuinely open-ended research. Permissions,
budgets, routing constraints and retries are enforced in plain code — an LLM never decides what
a user may access, how many steps may run, or when execution must stop.

## Graph topology

```mermaid
flowchart TB
    START([user query]) --> UNDERSTAND[classify<br/>PydanticAI: intent + complexity]
    UNDERSTAND --> PLAN[build plan<br/>PydanticAI: bounded steps<br/>kb_ids intersected with authorized scope]
    PLAN -->|chitchat| GEN
    PLAN -->|data_analysis / web_research| TOOLS
    PLAN -->|rag / hybrid| RETRIEVE
    RETRIEVE -->|complex + crew enabled| CREW
    RETRIEVE -->|otherwise| EVAL
    CREW --> EVAL
    TOOLS --> EVAL
    EVAL -->|insufficient &amp; iterations left| RETRIEVE
    EVAL -->|sufficient / budget spent| GEN[generate<br/>streamed tokens, citation contract]
    GEN --> VALIDATE[validate citations<br/>deterministic + bounded LLM retry]
    VALIDATE --> DONE([persist message,<br/>citations, sources, usage])
```

## Components

### 1. Query classifier (PydanticAI, structured output)
Outputs `intent ∈ {chitchat, rag, web_research, hybrid, data_analysis}` and
`complexity ∈ {simple, moderate, complex}` plus a decomposition flag. Falls back to a
deterministic heuristic (KBs configured → `rag`, else `chitchat`) if the model call fails —
the pipeline never blocks on a classifier. With `dynamic_routing: false` the same heuristic is
used unconditionally.

### 2. Execution planner (PydanticAI, structured output)
Produces at most 4 steps of type `rag_retrieval | web_search | web_fetch | tool`. **Defense in
depth:** any `kb_ids` a plan step carries are intersected with the pre-authorized set
(`build_plan` strips foreign ids). Planning runs only when `query_decomposition` is enabled and
complexity ≥ moderate; otherwise a single deterministic retrieval step is used.

### 3. Retrieval executor
Runs plan steps concurrently (bounded by `max_parallel_tasks` semaphore) through the shared
`RetrievalService` — same engine the `/search` playground uses. Emits `retrieval.started /
completed` with per-stage timing and counts.

### 4. Tool executor (MCP)
Executes tools enabled in the conversation config through the MCP server, each call carrying a
capability token, capped by `AGENT_MAX_TOOL_CALLS` and per-call timeouts. Every call emits
`tool.started / completed` with duration and a short summary — no raw blobs on the wire.

### 5. CrewAI deep-research crew (the delegation boundary)
Spawned only when **all** of these hold:
- classifier says `complex`,
- `agents.allow_crew_research` is true in the conversation config,
- `CREW_RESEARCH_ENABLED` is true in the environment,
- retrieval returned evidence.

The crew (research analyst → evidence critic → synthesizer) gets two tools: `knowledge_base_search`
(MCP `kb_search`, capability-token scoped to the authorized KBs) and `web_search` (MCP). Agents
run with hard iteration limits (`max_iter 3–4`), the whole crew under a 240 s `asyncio.wait_for`
in a worker thread. Its findings report flows back into generation as **additional context** —
citations still resolve against the orchestrator's chunk list, so nothing uncited can sneak in.

### 6. Evidence evaluator (PydanticAI, structured output)
Judges sufficiency, lists gaps, proposes ONE refined query. Insufficiency triggers a controlled
retry (back to retrieval) bounded by `agents.max_iterations`; the budget always terminates the
loop — the final generation is explicitly allowed to report missing evidence instead of guessing.

### 7. Response generator
Builds a numbered-source contract (`[n] → chunk`), streams tokens via the OpenAI-compatible
endpoint, emits `response.token` events, checks the cancel flag per delta, and records usage
from the stream's final usage chunk. System prompt embeds the untrusted-data rules (prompt
injection defense).

### 8. Citation validator
Purely deterministic: parses `[n]` references, rejects out-of-range citations, resolves the
cited subset into `execution_sources` + `citations.resolved` payload. If `citation_required`
and the model cited nothing despite having sources, one stricter-regeneration retry is made
(bounded, then it proceeds with what exists — honest output over infinite loops).

## Limits & failure semantics

| Control | Default | Behaviour on breach |
|---|---|---|
| `agents.max_iterations` | 5 | evidence loop stops, generation proceeds with gaps disclosed |
| `agents.max_parallel_tasks` | 3 | semaphore on concurrent retrieval steps |
| `AGENT_MAX_TOOL_CALLS` | 10 | further tool steps skipped |
| `AGENT_EXECUTION_TIMEOUT_SECONDS` | 300 | execution → `failed` with timeout error |
| Crew timeout | 240 s | crew aborted; execution continues without its report |
| Token budget | streamed usage | surfaced via `usage.updated` + stored per execution |
| Cancellation | Redis flag | checked between nodes and per token; terminal event emitted |

Failure classification: user cancel → `cancelled`; infra/model errors → `failed` (with
`execution.failed` event); insufficient evidence is **not** an error — the answer says so.

## Observability

Every stage emits the versioned event envelope (docs/ws-protocol.md) → Postgres
(`execution_events`) + Redis stream; the frontend inspector renders classification, plan,
retrieval stats, tool calls, crew progress, evidence verdicts and token usage without exposing
hidden chain-of-thought.
