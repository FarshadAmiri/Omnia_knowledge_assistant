# NEXUS — Agentic Knowledge Intelligence Platform

A production-oriented, multi-tenant **RAG + agentic research platform**. Upload documents into
knowledge bases, then chat through a LangGraph-orchestrated agent that retrieves from your
collections (query expansion, RAG fusion, reranking, semantic caching), searches the web when
needed, asks clarifying questions when a request is ambiguous, and remembers durable facts across
conversations. Every answer carries a fully inspectable **Execution Trace**.

![status](https://img.shields.io/badge/status-working%20MVP-blue) ![stack](https://img.shields.io/badge/stack-FastAPI%20·%20LangGraph%20·%20Next.js%20·%20Rust-6366f1)

---

## 1. Quick start

```bash
cp .env.example .env        # set SECRET_KEY, INTERNAL_SECRET, LLM_*, EMBEDDING_*
docker compose up -d --build
docker compose exec api python -m scripts.seed
```
Frontend: **http://localhost** · API docs: **http://localhost/api/docs** · RabbitMQ UI: **:15672**
Observability (`--profile observability`): Grafana :3001 · Langfuse :3100 · Prometheus :9090
Local model-free demo (`--profile demo`): adds a CPU embedding server (TEI).

**Demo accounts**: `admin@nexus.dev` / `change-me-immediately` (platform admin) ·
`alice@nexus.dev`, `bob@nexus.dev` / `demo-password-123`.

**Models**: any OpenAI-compatible endpoint. Chat: vLLM etc. (`LLM_BASE_URL`, `LLM_MODEL`).
Embeddings: **BAAI/bge-m3** recommended for multilingual (Persian ✓) — run TEI on your GPU box
(command in `.env.example`). Reranker: `bge-reranker-v2-m3` (GPU) or `bge-reranker-base`.
Break-glass admin: set `ADMIN_SETUP_TOKEN`, then `POST /api/v1/auth/setup-admin` (audited,
rate-limited; leave empty to disable).

---

## 2. How a query flows (the short version)

```
AuthZ (PostgreSQL) → semantic cache check → classify (intent + complexity)
  → [clarify if HITL enabled & ambiguous] → plan → route:
       chitchat ──────────────► generate
       rag ─► cache? ─► retrieve (expansion/fusion/rerank/pinned docs) ─► [crew] ─┐
       web/hybrid ─► iterative web search (style-budgeted) ─────────────────────┤
       data_analysis ─► tools ──────────────────────────────────────────────────┤
  ─► evaluate evidence (insufficient? → one refined retry, budgeted)
  ─► generate (streamed, numbered-source contract)
  ─► validate citations (deterministic) ─► persist (message, citations, sources, usage)
```
Every stage emits a versioned event → PostgreSQL (survives disconnects) + Redis (live WebSocket).

### Intents & complexity — what the classifier detects and what it changes

| Intent | Meaning | Workflow it triggers |
|---|---|---|
| `chitchat` | Greetings, small talk, meta questions | Direct generation, no retrieval |
| `rag` | Answerable from the user's documents | Cache check → retrieval (expansion/fusion/rerank) → evidence loop → generate |
| `web_research` | Needs current external info | Iterative web search (no answer cache — freshness) |
| `hybrid` | Internal docs + current external info | Retrieval **and** web search, fused in one answer |
| `data_analysis` | Computation over tabular data | Calculator/spreadsheet tools, then generate |

| Complexity | Meaning | Effect |
|---|---|---|
| `simple` | One direct lookup | Single retrieval step, no planning |
| `moderate` | Multi-part | Planning allowed; up to `max_iterations` evidence retries |
| `complex` | Multi-document comparison / investigation | Planning + **CrewAI deep-research crew** (if enabled) + full retry loop |

If classification fails or `dynamic_routing` is off, a deterministic fallback applies (KBs
configured → `rag`, else `chitchat`) — the pipeline never blocks on the classifier. All utility
agents (classify/plan/evaluate/clarify) run at temperature 0.1 for stable decisions.

### Response style → effort budgets

`concise` / `balanced` / `detailed` shape generation *and* research effort — small hard caps,
never exhaustive: web searches (1 / 2 / 3), refinement rounds (0 / 1 / 2), plus the answer length
and structure. A smart decision-maker (the evidence evaluator) spends the budget only when the
evidence actually needs it.

---

## 3. The algorithms (how each component works)

### Orchestration (LangGraph)
A typed state machine (`AgentState` dataclass) compiled per execution. Nodes: understand → plan →
clarify → route → {cache_check, retrieve, crew, tools, evaluate, generate, validate}. Conditional
edges implement the routing table above. Budgets are enforced in code: `max_iterations` evidence
retries, `max_parallel_tasks` retrieval semaphore, `AGENT_MAX_TOOL_CALLS`, a global execution
timeout, and cooperative cancellation (Redis flag checked between nodes and per token).
**Security rule**: permissions are resolved in PostgreSQL before the graph runs; the graph only
ever sees pre-authorized KB ids; plan steps carrying foreign KB ids are intersected server-side.

### Query expansion & RAG fusion (one user toggle)
*RAG fusion* implies expansion + decomposition — one switch drives all three:
1. **Expansion** — an LLM rewrites the question into up to 3 focused sub-queries (original +
   synonym phrasings + implied sub-questions), JSON-structured, with fallback to the original.
2. **Parallel retrieval** — each sub-query runs the full hybrid pipeline concurrently (bounded by
   `max_parallel_tasks`).
3. **Cross-query RRF fusion** — results from all sub-queries compete in ONE fused ranking:
   `score(chunk) = Σ 1/(60 + rank_in_each_leg)`; fused list is deduplicated, optionally reranked,
   thresholded, cut to `final_top_k`. Evidence found by *any* phrasing surfaces; the trace shows
   every fused query.

### Retrieval legs (per sub-query)
Dense (Qdrant HNSW cosine) + sparse (BM25-style via Qdrant IDF sparse vectors) fused with
**weighted RRF**: `α·w(dense_rank) + (1−α)·w(sparse_rank)` — `hybrid_alpha` genuinely trades
semantic vs lexical. Optional cross-encoder reranker (TEI-style `/rerank`; skipped gracefully when
no endpoint). Document pinning narrows any search to specific files the user is authorized for.

### Web research (when web search is on)
Iterative and tree-like, bounded by the response style:
1. First search on the planned query (or its expansion sub-queries — each becomes its own search).
2. A sufficiency verdict judges the snippets; if thin, ONE refined query (from the evaluator's
   `refined_query`) is searched — that result can propagate further rounds within budget.
3. Web results become citable `[n]` evidence alongside document chunks (web citations carry URLs).

### Evidence evaluation & controlled retry
After retrieval/tools, an evaluator judges sufficiency. Insufficient → list of gaps + ONE refined
retrieval query → loop back, bounded by `max_iterations`. When the budget is spent, generation
proceeds and explicitly reports what's missing instead of guessing.

### Human-in-the-loop (HITL)
When enabled, a conservative agent may pause the execution (`waiting_input`) to ask ONE short
question. The user answers inline or hits "stop asking" (`stop_asking`), optionally bounded by
`max_clarifications` (empty = unlimited). Answers resume the same execution with the Q/A folded
into the context. Q/A pairs persist in the execution's agent state — reload-safe.

### Context management (memory buffer + hierarchical summarization + memories)
Production-light, three mechanisms — none of them blocking a live query:
1. **Memory buffer** — the newest ~12 messages stay verbatim in the prompt.
2. **Hierarchical summarization** — when a conversation accumulates ≥ `context_summarize_threshold`
   messages beyond the last summary, a job merges the older messages INTO the existing rolling
   summary (summary-of-summary; one row per conversation — no unbounded growth). Summaries are
   injected into later prompts.
3. **Memory extraction** — durable user facts (preferences, projects, constraints) extracted from
   each exchange, deduplicated, stored per user; **searchable/editable/deletable** by the user in
   the Memories modal; injected into future answers.
**Queueing**: summarization/extraction run on a dedicated RabbitMQ queue consumed with
**prefetch=1** in the worker's second consumer loop — user executions always win the event loop
and the LLM first; jobs are tiny (~300 output tokens) so vLLM occupancy stays negligible.
**Incognito**: per-conversation switch — no summaries, no memory extraction, no title learning;
existing memories are not injected either.

### Semantic caching (researched, production-grade)
Best for FAQ-style traffic over stable corpora. Design decisions: tenant-scoped entries;
similarity threshold (default 0.92) on query embeddings; **invalidated automatically when any
document in the tenant changes** (version-bump key); TTL (24 h); **never caches tool/web-assisted
answers** (time-sensitive) or short/uncited answers when citations are required; hits replay the
cached answer chunked **with its citations** and are marked in the event stream, trace and UI;
platform kill-switch (`SEMANTIC_CACHE_ENABLED`) + Prometheus hit-rate metrics; the toggle lives in
Advanced for power users.

### Document ingestion & tables
Upload → **Rust** fingerprint/validation (streaming SHA-256, magic-byte sniffing, extension-mismatch
rejection, zip-bomb/traversal verdicts) → MinIO → RabbitMQ → worker: parse → **text re-flow**
(PDF word-fragment reconstruction, de-hyphenation) → **table extraction** (pdfplumber for PDFs;
markdown tables for DOCX/XLSX/CSV/HTML) → chunking (recursive / fixed / structure-aware;
**table-aware** — tables split by rows with header repetition) → embeddings → Qdrant.
**Incremental indexing**: replacing a file creates version N+1 and atomically swaps vectors;
deleting removes file + rows + vectors. Charts/figures are not interpreted (future: vision LLM).

### Evaluation (admin)
Auto-generates grounded questions (LLM, easy/medium/hard) over a collection, runs them through the
real configured pipeline, reports **deterministic** Recall@K / MRR / nDCG@K / Precision@K, measured
latency percentiles, and **optional judge-LLM answer scoring** (faithfulness/relevance 1–5,
separately labeled as opinionated). Runs persist with time + admin; expandable history.

---

## 4. Features at a glance

| Area | What you get |
|---|---|
| Chat | Live token streaming, auto-scroll, cancel, **Execution Trace modal**, HITL clarification cards, incognito mode |
| Retrieval | Hybrid (weighted RRF), query expansion + RAG fusion (one toggle), reranker, pinned documents, per-conversation versioned config with reset-to-defaults |
| Memory | Rolling conversation summaries + durable user memories (searchable/editable/deletable) |
| Knowledge | Multi-format ingestion incl. tables, incremental re-index, versioning, zip support (Rust-guarded) |
| Multi-tenancy | Personal workspaces + orgs, teams, resource grants; RBAC resolved in PostgreSQL only |
| Assistants | Managed assistants with prompts, KB subsets, per-assistant tools |
| Admin | Org-scoped user management, teams, permissions, audit log, evaluation runner; platform-admin break-glass bootstrap |
| Realtime | Versioned WS protocol, seq-based replay — executions survive disconnects |
| Observability | Prometheus/Grafana, optional Langfuse, structured logs, cache hit-rate metrics, `/readyz` per-dependency |

## 5. Tech stack & architecture

| Layer | Technology |
|---|---|
| Frontend | Next.js 15 + TypeScript (strict), Tailwind, shadcn-style UI, react-query v5, zustand |
| API | Python 3.12 + FastAPI (REST + WS gateway), SQLAlchemy 2.x async, Alembic-ready |
| Shared core | `packages/nexus-core` — models, security, clients, retrieval, ingestion, context mgmt (single source of truth) |
| Orchestration | LangGraph (state machine) + PydanticAI (typed agents) + CrewAI (deep-research crew) |
| Ingestion | Python workers (pypdf + pdfplumber, python-docx, openpyxl, BS4; optional Docling) |
| Systems | Rust + Axum (fingerprinting, validation, zip safety) |
| Tools | MCP server (FastMCP) with capability tokens + SSRF protection |
| Data | PostgreSQL · Qdrant (dense + IDF-sparse) · Redis · MinIO · RabbitMQ (DLQ + priority queues) |
| Delivery | Docker Compose (profiles: `demo`, `observability`), nginx |

```text
Next.js ── Nginx ── FastAPI ──► PostgreSQL (authz authority)
                  │       └─► RabbitMQ ─► Ingestion Worker ─► MinIO + Qdrant
                  │                  └──► Agent Worker (LangGraph/PydanticAI/CrewAI)
                  └─ WS /ws/executions/{id} ── Redis streams ──┘ (plus low-priority context queue)
                              MCP Server (tools) · Rust service (upload safety)
```

## 6. Data model (brief — DDL in `packages/nexus-core/nexus_core/db/models.py`)

Identity: `users` · `organizations` (personal|organization) · `organization_members` · `teams` ·
`team_members` · `resource_permissions` · `refresh_tokens`. Knowledge: `knowledge_bases` ·
`documents` · `document_versions` · `document_chunks` · `ingestion_jobs`. Assistants:
`assistants` (+KB/tool links). Chat: `conversations` (incognito flag) · `messages` ·
`conversation_configurations` (append-only versions) · `executions` (config snapshot) ·
`execution_events` (seq replay) · `execution_sources`. Context: `conversation_summaries` (rolling)
· `memories` (per user). Platform: `tools` · `audit_logs` · `usage_records` · profiles ·
`evaluation_datasets`/`evaluation_runs`.

## 7. Honest limitations & future work

- **Charts/figures are not interpreted** (tables are). Future: Docling page OCR + a vision-L via
  the same vLLM endpoint — no architecture change needed.
- Scanned PDFs need the optional Docling backend; embedding-model switches require reprocessing;
  web search = DuckDuckGo (no key) or Tavily; no GraphRAG by design; judge-based evaluation
  quality depends on the judge model.
- The HITL clarifier is conservative but model-dependent — a 4B model asks more than a larger one;
  users control max-questions and stop-asking.

## 8. Docs & tests

`docs/architecture.md` · `security.md` · `agent-workflow.md` · `database.md` · `deployment.md` ·
`evaluation.md` · `decisions/ADRs.md` · `api-contract(-v2).md` · `ws-protocol.md` ·
`frontend-guide.md`.

```bash
cd packages/nexus-core && pytest tests/ -q   # security matrix, chunking/tables, metrics, tokens, cache
cd services/api && pytest tests/ -q          # auth, RBAC over HTTP, tenant isolation, config versioning
```
