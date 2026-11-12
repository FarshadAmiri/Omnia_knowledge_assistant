# NEXUS Architecture

## System overview

```mermaid
flowchart TB
    subgraph Client
        FE[Next.js Frontend]
    end

    subgraph Edge
        NG[Nginx reverse proxy :80]
    end

    subgraph Services
        API[FastAPI API :8000<br/>REST + WS gateway]
        IW[Ingestion Worker<br/>parse→chunk→embed→index]
        AW[Agent Worker<br/>LangGraph + PydanticAI + CrewAI]
        MCP[MCP Server :8081<br/>tools + capability auth]
        RS[Rust Service :8090<br/>fingerprint/validate/zip-safety]
    end

    subgraph Data
        PG[(PostgreSQL)]
        RD[(Redis)]
        MQ[[RabbitMQ]]
        S3[(MinIO)]
        QD[(Qdrant)]
    end

    subgraph External
        LLM[vLLM / OpenAI-compatible LLM]
        EMB[Embedding endpoint]
        RR[Reranker endpoint]
        WEB[Public web]
    end

    FE -->|HTTP /api, WS /ws| NG
    NG --> API
    API --> PG & RD & MQ & S3 & QD
    API -. upload validation .-> RS
    MQ --> IW & AW
    IW --> S3 & QD & PG & EMB
    IW -. zip inspection .-> RS
    AW --> PG & RD & QD & MCP
    AW --> LLM & EMB
    MCP -->|SSRF-guarded fetch| WEB
    MCP --> QD & PG & S3
    API -. optional tracing .-> LF[Langfuse]
    API -->|/metrics| PROM[Prometheus → Grafana]
```

## Services and responsibilities

| Service | Tech | Responsibility |
|---|---|---|
| **api** | FastAPI | Auth, RBAC enforcement, all REST resources, execution dispatch, WebSocket gateway, metrics |
| **ingestion-worker** | Python, aio-pika | Consumes `ingestion.jobs`: download → parse → chunk → embed → Qdrant upsert; safe archive expansion (gated by Rust verdict) |
| **agent-worker** | LangGraph, PydanticAI, CrewAI | Consumes `agent.jobs`: orchestrates classify → plan → retrieve/tools/crew → evaluate → generate → validate; persists events/messages/sources |
| **mcp-server** | FastMCP (streamable HTTP) | Tool surface: calculator, datetime, web_search, web_fetch (SSRF-hardened), kb_search + spreadsheet_analysis (capability-token scoped) |
| **rust-ingestion** | Axum | CPU-bound + memory-safety-critical: SHA-256 fingerprinting, magic-byte sniffing, upload validation rules, zip-bomb/traversal inspection |
| **frontend** | Next.js 15 | Chat workspace with live execution inspector, KB/document management, assistants, admin, analytics |

## The shared core (`packages/nexus-core`)

All Python services import one package — no duplicated business logic:

- `config` — env-driven `Settings` (cached per process)
- `db` — SQLAlchemy 2.x models (25 tables), engine/session lifecycle
- `security` — bcrypt passwords, JWT access/refresh, **capability tokens**, the `AuthorizationService` (RBAC + resource grants)
- `clients` — Redis (event streams, rate limiting), RabbitMQ (topology + retry/DLQ), MinIO, Qdrant (collections, hybrid search, weighted RRF), LLM/embeddings/reranker (OpenAI-compatible), Rust service
- `ingestion` — parsers (7 formats), 3 chunking strategies, pipeline orchestration
- `retrieval` — `RetrievalService`: embedding → dense/sparse/hybrid → dedupe → rerank → threshold
- `evaluation` — deterministic retrieval metrics (Recall@K, Precision@K, MRR, nDCG)

## Execution lifecycle

```mermaid
sequenceDiagram
    participant U as Frontend
    participant A as API
    participant MQ as RabbitMQ
    participant W as Agent Worker
    participant R as Redis
    participant G as LangGraph graph

    U->>A: POST /executions {conversation_id, content}
    A->>A: authorize KBs, snapshot config (v N)
    A->>MQ: publish agent.execute
    A-->>U: 202 {execution_id}
    U->>A: WS /ws/executions/{id}?last_seq=0
    MQ->>W: consume job
    W->>G: ainvoke(AgentState)
    loop each stage
        G->>R: events (seq INCR) — agent.status, retrieval.*, tool.*, crew.*, response.token
        W->>PG: persist ExecutionEvent
    end
    R-->>U: live events (mirrored stream)
    G->>W: final state
    W->>PG: assistant message + citations + sources + usage
    W-->>U: execution.completed
```

Key guarantees:
- **Disconnect-safe**: every event gets a monotonic `seq`, persisted in Postgres, mirrored in a Redis stream (maxlen 2000). Reconnect with `last_seq` replays exactly-once (client dedupes).
- **Cancel-safe**: cancel sets a Redis flag + status; nodes and the token stream check it cooperatively.
- **Worker death**: execution row remains `running` until timeout; a restart re-runs only queued jobs (idempotent handlers).

## Retrieval pipeline

```
query ─► embed (external endpoint, batched)
      ─► sparse token map (deterministic hashing + Qdrant IDF modifier)
      ─► per-collection search:
            dense  : HNSW cosine + threshold
            sparse : BM25-ish lexical via sparse IDF
            hybrid : weighted RRF  score = α·w(dense_rank) + (1-α)·w(sparse_rank)
      ─► dedupe (doc, page, content-hash)
      ─► optional rerank (TEI/Jina/Cohere-style /rerank)
      ─► threshold + final_top_k
```

Collections are per embedding profile (`nexus_e{profile_id}`) — compatible-dimension grouping per the multi-tenant strategy (spec §4.3). Payload indexes exist on `tenant_id`, `knowledge_base_id`, `document_id`, `document_version`, `visibility`, `language`.

## Why the Rust service exists (and where it doesn't)

Rust owns exactly three responsibilities where it measurably wins:
1. **Concurrent streaming SHA-256 fingerprinting** of uploads (CPU-bound).
2. **Magic-byte MIME sniffing** with extension-mismatch detection (upload hardening).
3. **Zip-safety inspection** — traversal paths, symlink entries, compression-ratio bombs, entry/size budgets — before any Python code touches an archive byte.

Parsing, chunking and embedding stay in Python (ecosystem: Docling/pypdf/pandas). The service is optional: `RUST_SERVICE_ENABLED=false` degrades gracefully to Python-side checks (documented in ADR-0005).
