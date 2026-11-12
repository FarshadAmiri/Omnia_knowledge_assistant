# ADRs — Architecture Decision Records

| # | Decision | Status |
|---|----------|--------|
| [0001](#adr-0001-langgraph--pydanticai--crewai-as-a-delegation-layer) | LangGraph + PydanticAI + CrewAI as a delegation layer | Accepted |
| [0002](#adr-0002-string-enums-instead-of-postgres-enums) | String enums instead of PostgreSQL enums | Accepted |
| [0003](#adr-0003-personal-workspaces-are-tenants) | Personal workspaces are tenants | Accepted |
| [0004](#adr-0004-weighted-rrf-computed-client-side) | Weighted RRF computed client-side (not native Fusion) | Accepted |
| [0005](#adr-0005-rust-service-owns-fingerprinting-and-zip-safety) | Rust service owns fingerprinting and zip safety | Accepted |
| [0006](#adr-0006-capability-tokens-for-mcp-scoping) | Capability tokens for MCP scoping | Accepted |
| [0007](#adr-0007-create_all-bootstrap--wired-alembic) | `create_all` bootstrap + wired Alembic | Accepted |
| [0008](#adr-0008-sparse-leg-via-qdrant-idf-sparse-vectors) | Sparse leg via Qdrant IDF sparse vectors | Accepted |
| [0009](#adr-0009-mvp-scope-and-known-gaps) | MVP scope and known gaps | Accepted |
| [0010](#adr-0010-shared-core-package-over-code-duplication) | Shared core package over code duplication | Accepted |

---

## ADR-0001: LangGraph + PydanticAI + CrewAI as a delegation layer

**Context.** The platform needs one stateful orchestration path, typed decisions, and — per
product direction — a CrewAI multi-agent option for complex research.

**Decision.** LangGraph is the single orchestrator. PydanticAI provides four bounded agents with
structured outputs (classifier, planner, evidence evaluator; citation validation stays
deterministic). CrewAI is not a second orchestrator: it is a **delegation target** the graph
invokes only for complex research queries, under its own timeout, with findings returned as
context — never as the answer itself.

**Consequences.** One mental model for control flow; CrewAI failures degrade gracefully (error
event, execution continues); typed outputs are validated at every LLM boundary.

## ADR-0002: String enums instead of PostgreSQL enums

**Context.** Status/role/permission vocabularies evolve (e.g. adding a visibility mode).

**Decision.** Store validated strings; keep vocabularies as Python constants
(`models.Role`, `Permission`, …). Rationale: `ALTER TYPE` migrations are painful and additive
changes are the common case.

**Consequences.** DB-level check constraints are not exhaustive; application validation is the
authority (tests cover the matrix).

## ADR-0003: Personal workspaces are tenants

**Context.** The spec has both personal KBs and organizations with identical permission needs.

**Decision.** `organizations.type ∈ {personal, organization}`; every user gets a personal tenant
at registration. One permission code path for both worlds.

**Consequences.** No special-casing in the authorization engine; the org switcher in the UI maps
1:1 to tenants.

## ADR-0004: Weighted RRF computed client-side (not native Fusion)

**Context.** Spec §7 wants an exposed `hybrid_alpha`; Qdrant's native `Fusion.RRF` is unweighted.

**Decision.** Run dense and sparse legs as separate `query_points` calls (concurrently) and fuse
in Python: `score = α·1/(k+rank_dense) + (1-α)·1/(k+rank_sparse)`, k=60.

**Consequences.** `hybrid_alpha` genuinely trades dense vs sparse influence; fusion is testable
without Qdrant; cost is one extra round-trip (acceptable at this scale).

## ADR-0005: Rust service owns fingerprinting and zip safety

**Context.** Spec §6/§8: justify polyglot with a clear systems-level responsibility.

**Decision.** Axum service with three endpoints: `/internal/fingerprint` (streaming SHA-256 +
magic bytes), `/internal/validate` (size/extension/filename rules), `/internal/inspect/archive`
(zip-bomb/traversal/symlink verdicts). Auth via shared internal token. Python keeps parsing,
chunking, embedding. When `RUST_SERVICE_ENABLED=false`, Python-side checks cover the basics and
archives are rejected with a clear error.

**Consequences.** Memory-safety-critical parsing of untrusted archives leaves Python; the
service is optional at runtime (graceful degradation, documented); benchmarking hooks are its
reason to exist (spec Phase 8).

## ADR-0006: Capability tokens for MCP scoping

**Context.** MCP tools must respect authorization without the MCP server holding RBAC logic or
trusting its caller.

**Decision.** The agent-runtime mints a 5-minute HS256 token (`INTERNAL_SECRET`) embedding
`user_id`, `tenant_id` and the exact authorized KB ids. MCP tools verify it and intersect any
requested scope with it. No token → the tool refuses.

**Consequences.** Short blast radius on token leak (5 min, narrow scope); the enforcement point
remains Postgres-backed resolution in agent-runtime; the MCP server is stateless regarding users.

## ADR-0007: `create_all` bootstrap + wired Alembic

**Context.** A working first release must boot with zero manual steps; formal migrations are
still expected of a production system.

**Decision.** API startup runs idempotent `Base.metadata.create_all` (dev/bootstrap). Alembic is
fully wired (async env.py, metadata bound) for production: `alembic revision --autogenerate` +
`upgrade head`. Documented in database.md.

**Consequences.** Zero-friction first run and tests on SQLite; schema evolution beyond "new
tables" requires generating a migration — called out as a known gap (ADR-0009).

## ADR-0008: Sparse leg via Qdrant IDF sparse vectors

**Context.** Lexical retrieval without adding a heavyweight sparse-embedding model or service.

**Decision.** Deterministic tokenizer + stable token hashing → sparse vectors stored in a named
Qdrant sparse vector with `modifier=IDF`, giving BM25-like scoring computed server-side. Same
functions run at index and query time (`build_sparse_map`).

**Consequences.** No external model dependency, exact-term matching works, hybrid fusion is
meaningful; downside: no semantic expansion of the sparse leg (dense leg covers semantics).

## ADR-0009: MVP scope and known gaps

**Accepted gaps** (each has a documented path, none is silently claimed done):

1. Embedding-profile change requires document reprocess (no background reindex fan-out yet).
2. LangGraph Postgres checkpointer not wired — execution state/events are persisted; a worker
   crash mid-execution marks it failed rather than resuming.
3. No OCR by default; scanned PDFs need `PARSING_BACKEND=docling` (heavy image).
4. Web search defaults to DuckDuckGo HTML (Tavily via env) — no other providers yet.
5. No GraphRAG by design (spec exclusion); retrieval interface stays extensible.
6. Formal Alembic migration files not yet generated (ADR-0007).
7. Python-code-execution tool deliberately absent pending a real sandbox.
8. Single-node Compose deployment; no horizontal scaling story yet.

## ADR-0010: Shared core package over code duplication

**Context.** Four Python services need the same models, security, clients and retrieval engine.

**Decision.** `packages/nexus-core` is a real installable package (`pip install ./packages/nexus-core`)
imported by api, agent-runtime, ingestion-worker and mcp-server. Services contain only their
service-specific logic (routes / graph / consumer / tools).

**Consequences.** One source of truth for the security-critical code; Docker layer caching
installs core first; the trade-off is a slightly fatter image per service — acceptable.
