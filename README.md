# OMNIA — Agentic Knowledge Intelligence Platform

*(formerly NEXUS — renamed; containers/paths keep the internal `nexus` project name)*

A production-oriented, multi-tenant **RAG + agentic research platform**: upload documents into
knowledge bases, then chat through a LangGraph-orchestrated agent that retrieves from your
collections (query expansion, RAG fusion, reranking, semantic caching), searches the web with
keyword-driven loops, asks clarifying questions when a request is ambiguous, remembers durable
facts across conversations, and shows a **full Execution Trace** for every answer.

---

## 1. Quick start

```bash
cp .env.example .env        # set SECRET_KEY, INTERNAL_SECRET, LLM_*, EMBEDDING_*
docker compose up -d --build
docker compose exec api python -m scripts.seed
```

Frontend: **http://localhost** · API docs: **http://localhost/api/docs** · RabbitMQ UI: **:15672**
Observability (`--profile observability`): Grafana :3001 · Langfuse :3100 · Prometheus :9090
Model-free demo (`--profile demo`): local CPU embedding server (TEI).

**Demo accounts**: `admin@nexus.dev` / `change-me-immediately` (platform admin) ·
`alice@nexus.dev`, `bob@nexus.dev` / `demo-password-123`.

**Models**: any OpenAI-compatible endpoint. Chat: vLLM etc. (`LLM_BASE_URL`, `LLM_MODEL`).
Embeddings: **BAAI/bge-m3** recommended for multilingual (Persian ✓) via TEI on a GPU box
(command in `.env.example`). Reranker: `bge-reranker-v2-m3` (GPU) / `bge-reranker-base`.
Break-glass admin: `ADMIN_SETUP_TOKEN` env + `POST /api/v1/auth/setup-admin` (audited, rate-limited).

---

## 2. The query lifecycle (overview)

```mermaid
flowchart TB
    Q([User question]) --> AUTH[AuthZ - authorized KBs resolved in PostgreSQL]
    AUTH --> CACHE{Semantic cache hit?}
    CACHE -->|yes| REPLAY[Stream cached answer + citations]
    CACHE -->|no| CLS[Intent + complexity classification]
    CLS --> HITL{HITL on AND ambiguous?}
    HITL -->|yes| ASK[Pause - ask ONE clarifying question]
    ASK --> CLS
    HITL -->|no| PLAN[Plan + query expansion]
    PLAN -->|chitchat| GEN
    PLAN -->|rag| RET[Hybrid retrieval - expansion/fusion/rerank/pinned docs]
    PLAN -->|web or hybrid| WEB[Iterative keyword web search]
    PLAN -->|data_analysis| TOOLS[Calculator / spreadsheet / datetime]
    RET --> CREW{Complex AND crew on?}
    CREW -->|yes| CREWRUN[CrewAI deep-research crew]
    CREWRUN --> EVAL
    RET --> EVAL[Evaluate evidence sufficiency]
    WEB --> EVAL
    TOOLS --> EVAL
    EVAL -->|insufficient AND budget left| RETRY[Refined query - retry]
    RETRY --> RET
    EVAL -->|sufficient or budget spent| GEN[Generate - streamed, numbered sources]
    GEN --> VAL[Validate citations + confidence score]
    VAL --> PERSIST([Persist message, citations, sources, usage, memories])
```

---

## 3. Core components — algorithms

### 3.1 Intent detection & routing

A PydanticAI agent (temperature 0.1, structured output) classifies every query. If it fails or
`dynamic_routing` is off, a deterministic fallback applies (KBs configured → `rag`, else
`chitchat`) — the pipeline never blocks on the classifier.

```mermaid
flowchart TB
    Q([Query]) --> R{Role context + KBs available?}
    R -->|chitchat| C1[Direct answer - no retrieval]
    R -->|rag| C2[Cache check -> retrieval pipeline]
    R -->|web_research| C3[Keyword web loop only - answer cache skipped for freshness]
    R -->|hybrid| C4[Retrieval + web loop, fused answer]
    R -->|data_analysis| C5[Tools first - then generate]
    C2 & C3 & C4 & C5 --> CX{Complexity}
    CX -->|simple| S[Single retrieval step]
    CX -->|moderate| M[Planning + up to max_iterations retries]
    CX -->|complex| X[Planning + CrewAI crew + full retry loop]
```

### 3.2 Query expansion & RAG fusion (one toggle drives all three)

The expansion agent **corrects domain-mismatched user terminology** — it decides the right
vocabulary instead of copying user errors — and is role-aware (injects the user's
responsibilities digest).

```mermaid
flowchart TB
    Q([User question]) --> LLM[Expansion agent - role-aware, temp 0.1]
    LLM --> SQ[2-3 corrected sub-queries]
    LLM --> KW[2-4 keywords for web search]
    SQ --> P1[Parallel hybrid retrieval per sub-query]
    subgraph "Each leg"
        D[Dense HNSW cosine] --- SPS[Sparse BM25-style IDF]
    end
    P1 --> FUSE[Cross-query weighted RRF fusion<br/>score = Σ 1/(60 + rank)]
    FUSE --> DEDUP[Dedupe] --> RR{Reranker on?}
    RR -->|yes| RER[Cross-encoder re-score]
    RR -->|no| THR
    RER --> THR[Threshold + final_top_k]
    KW -.->|web search on| WEBLOOP[Web keyword loop]
```

**RAG fusion toggle** = expansion ON + decomposition ON + per-sub-query retrieval + RRF fusion —
one switch, enforced in the backend validator.

### 3.3 Iterative web research (keyword-driven, style-budgeted)

```mermaid
flowchart TB
    S1([Search 1: planned query]) --> J{Evidence sufficiency + style budget}
    J -->|thin AND budget left| K1[Search keyword 1]
    K1 --> J2{Still thin?}
    J2 -->|yes| K2[Search keyword 2]
    J2 -->|yes| KAB[Search keyword1 + keyword2 combined]
    K1 & K2 & KAB --> J
    J -->|sufficient OR budget spent| OUT([Web results become citable n-evidence])
```

Budget by response style: **concise** = 1 search, **balanced** = 2 + 1 refinement,
**detailed** = 3 + 2 refinements. Hard-capped — detailed never means exhaustive.

### 3.4 Human-in-the-loop (HITL)

```mermaid
flowchart TB
    P([After planning]) --> C{HITL enabled AND stop-asking NOT set AND within max?}
    C -->|no| GO[Continue workflow]
    C -->|yes| D{Clarifier: genuinely blocking ambiguity?}
    D -->|no| GO
    D -->|yes| PAUSE[Execution parked in waiting_input]
    PAUSE --> UI[Chat shows question card - Answer / Continue without clarifications]
    UI --> ANS([Answer -> clarify API -> resume with Q/A folded into context])
    UI --> SKIP([Stop asking -> resume, no more questions this execution])
```

### 3.5 Context management (memory buffer + hierarchical summaries + memories)

```mermaid
flowchart TB
    subgraph "Every answer"
        B[Buffer - newest ~12 messages verbatim] --> PROMPT
        S[Latest rolling summary of older messages] --> PROMPT
        M[Top durable memories for this user] --> PROMPT[Prompt assembly]
    end
    DONE([Execution completed]) --> INC{Incognito?}
    INC -->|yes| SKIP[Learn nothing - skip all jobs]
    INC -->|no| NEW{Messages since last summary >= threshold?}
    NEW -->|yes| Q1[Queue summarize job - low priority]
    NEW -->|no| Q2[Queue memory-extraction job]
    Q1 --> MERGE[LLM merges older messages INTO the rolling summary - one row per conversation]
    Q2 --> EXT[LLM extracts 0-3 durable facts - deduped - into memories table]
    MEM([User can search / edit / delete every memory in the Memories modal])
```

All maintenance runs on a **dedicated RabbitMQ queue consumed with prefetch=1** — user
executions always win the worker and the LLM first; jobs are tiny (~300 tokens).

### 3.6 Semantic caching

```mermaid
flowchart TB
    Q([Query]) --> E[Embed query]
    E --> L{Similar entry >= threshold 0.92<br/>AND same model AND version unchanged?}
    L -->|yes| HIT[Stream cached answer in chunks + replay citations - marked in trace]
    L -->|no| LIVE[Normal retrieval + generation -> store answer with citations]
    DOC([Any document added / replaced / deleted]) --> V[Bump tenant version key]
    V --> INV[All cached answers for that tenant become unreachable instantly]
```

Only clean RAG answers are cached — tool/web-assisted, short, or uncited answers never enter the
cache. Platform kill-switch: `SEMANTIC_CACHE_ENABLED`.

### 3.7 Confidence & citation validation

```mermaid
flowchart TB
    A([Generated answer]) --> P[Parse all n references]
    P --> V{Every n resolves to a real source?}
    V -->|no| INV[Mark invalid + drop dangling references]
    V -->|yes| OK[All citations valid]
    P --> COV[coverage = cited / total sources]
    P --> SUF{Evidence was sufficient?}
    SUF -->|yes| S1[0.4 x 1.0]
    SUF -->|no| S2[0.4 x 0.4]
    P --> DEP[0.25 x min 1, evidence_chunks / 5]
    COV & S1 & S2 & DEP --> SCORE[confidence = 0.35 x coverage + ... ]
    SCORE --> LVL[high >= 0.75 - medium >= 0.5 - low below]
    SCORE --> T([Shown in Execution Trace + persisted per execution])
```

If citations are required and the answer has none despite sources existing, one stricter
regeneration retry runs (bounded) — then it reports honestly.

### 3.8 Role-aware RAG

```mermaid
flowchart TB
    ADM([Admin sets job title + responsibilities<br/>Administration -> Users -> role dialog]) --> DB[(organization_members<br/>job_title - responsibilities)]
    DB --> LOAD[Agent worker loads the requester's digest per query]
    LOAD --> INJ[Injected into: intent classification - query expansion - answer generation]
    INJ --> OUT([Terminology, depth and emphasis match the user's role])
```

Editable **only** by org admins; changes are audited. Digest is dense by design.

---

## 4. Document ingestion pipeline

```mermaid
flowchart TB
    U([Upload - max 25 MB per file<br/>pdf docx txt md csv xlsx html zip]) --> V{Rust service}
    V -->|SHA-256 + magic-byte sniff + extension-mismatch + zip-bomb check| MINIO[Store in MinIO]
    V -->|fail| REJ([Rejected with reason])
    MINIO --> MQ[RabbitMQ job]
    MQ --> W{File type}
    W -->|pdf| PP[pypdf text + re-flow + pdfplumber tables -> markdown]
    W -->|docx| DW[python-docx paragraphs + tables -> markdown]
    W -->|xlsx csv| XL[Sheets/rows -> markdown tables]
    W -->|html| HT[BS4 text + tables -> markdown]
    W -->|zip| ZI[Rust-approved entries -> child documents]
    PP & DW & XL & HT & ZI --> CH[Chunking: recursive / fixed / structure-aware<br/>tables split by rows with header repetition]
    CH --> EM[Embeddings: bge-small local or bge-m3 GPU]
    EM --> IX[Qdrant: dense + IDF-sparse vectors, doc_metadata payload]
    IX --> DONE([Indexed - versioned - searchable])
```

**Capability boundaries (honest):**
- ✅ Tables (PDF via pdfplumber; DOCX/XLSX/CSV/HTML → markdown), markdown headings drive structure-aware chunking, PDF text re-flow (word-per-line repair, de-hyphenation)
- ⚠️ **Images / charts: not interpreted** — future: vision-LLM via the same vLLM endpoint
- ⚠️ **Handwritten / skewed / low-quality scans: need `PARSING_BACKEND=docling`** (OCR-capable layout backend) — default backend has no OCR
- Incremental indexing: replace a file → version N+1, vectors swapped atomically; delete removes file + rows + vectors

---

## 5. Feature matrix

| Area | What you get |
|---|---|
| Chat | Live token streaming, auto-scroll, cancel, rich citation chips (doc + page), HITL clarification cards, incognito mode, Execution Trace modal |
| Retrieval | Hybrid (weighted RRF), expansion + RAG fusion (one toggle), keyword web loop, reranker, pinned documents, versioned per-conversation config with reset-to-defaults |
| Memory | Rolling conversation summaries + durable user memories (searchable/editable/deletable), incognito |
| Knowledge | 7 formats + zip, tables, incremental re-index, versions, user metadata on chunks |
| Admin | Org-scoped users (create/edit/password reset), role digests for RAG, teams, permissions, audit log, evaluation runner, break-glass bootstrap |
| Realtime | Versioned WS protocol, seq-based replay — executions survive disconnects |
| Observability | Prometheus/Grafana, optional Langfuse, cache hit-rate metrics, `/readyz` |

## 6. Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 15 + TypeScript (strict), Tailwind, shadcn-style UI, react-query v5, zustand |
| API | Python 3.12 + FastAPI (REST + WS gateway), SQLAlchemy 2.x async |
| Shared core | `packages/nexus-core` — models, security, clients, retrieval, ingestion, context mgmt |
| Orchestration | LangGraph (workflow) + PydanticAI (typed agents) + CrewAI (deep-research crew) |
| Memory/Context | Custom module (buffer + rolling summaries + durable memories) on PostgreSQL/Redis/RabbitMQ |
| Ingestion | pypdf + pdfplumber, python-docx, openpyxl, BS4; optional Docling |
| Systems | Rust + Axum (fingerprinting, validation, zip safety) |
| Tools | MCP server (FastMCP) with capability tokens + SSRF protection |
| Data | PostgreSQL · Qdrant · Redis · MinIO · RabbitMQ · Nginx |

## 7. Data model (brief)

Identity: `users` · `organizations` · `organization_members` (role + **job_title/responsibilities digest**) ·
`teams` · `resource_permissions` · `refresh_tokens`. Knowledge: `knowledge_bases` · `documents` ·
`document_versions` · `document_chunks` · `ingestion_jobs`. Assistants: `assistants` (+KB/tool links).
Chat: `conversations` (incognito) · `messages` · `conversation_configurations` (versioned) ·
`executions` (config snapshot + confidence) · `execution_events` · `execution_sources`.
Context: `conversation_summaries` · `memories`. Platform: `tools` · `audit_logs` · `usage_records` ·
profiles · `evaluation_datasets`/`evaluation_runs`.

## 8. Evaluation (admin)

Administration → **Evaluations**: samples documents, LLM-generates grounded questions
(easy/medium/hard), runs them through the real configured pipeline → deterministic
Recall@K / MRR / nDCG@K / Precision@K + latency percentiles + optional judge-LLM answer scoring
(faithfulness/relevance, labeled as opinionated). Reports persist with time + admin.

## 9. Honest limitations & future work

- Charts/images not interpreted (future: vision-LLM via vLLM); handwritten/skewed scans need Docling
- Embedding-model switches require reprocessing; web search = DuckDuckGo/Tavily; no GraphRAG by design
- HITL eagerness depends on model size; confidence is heuristic, not calibrated probability

## 10. Docs & tests

`docs/architecture.md` · `security.md` · `agent-workflow.md` · `database.md` · `deployment.md` ·
`evaluation.md` · `decisions/ADRs.md` · `api-contract(-v2).md` · `ws-protocol.md`.

```bash
cd packages/nexus-core && pytest tests/ -q   # security matrix, chunking, metrics, tokens, cache
cd services/api && pytest tests/ -q          # auth, RBAC, tenant isolation, config versioning
```
