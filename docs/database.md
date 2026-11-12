# NEXUS Database Schema

PostgreSQL is the authoritative store. SQLAlchemy 2.x models live in
`packages/nexus-core/nexus_core/db/models.py`. Enum-like columns are strings validated at the
application layer (ADR-0002); JSONB is used only for genuinely flexible payloads.

## Entity relationship overview

```mermaid
erDiagram
    users ||--o{ organization_members : joins
    organizations ||--o{ organization_members : has
    organizations ||--o{ teams : has
    teams ||--o{ team_members : has
    users ||--o{ team_members : joins
    users ||--o{ refresh_tokens : has

    organizations ||--o{ knowledge_bases : "tenant owns"
    embedding_profiles ||--o{ knowledge_bases : configures
    knowledge_bases ||--o{ documents : contains
    documents ||--o{ document_versions : versions
    documents ||--o{ document_chunks : chunks
    documents ||--o{ ingestion_jobs : processes

    organizations ||--o{ assistants : "tenant owns"
    assistants ||--o{ assistant_knowledge_bases : attaches
    assistants ||--o{ assistant_tool_permissions : grants

    users ||--o{ conversations : creates
    conversations ||--o{ messages : contains
    conversations ||--o{ conversation_configurations : versions
    conversations ||--o{ executions : runs
    executions ||--o{ execution_events : emits
    executions ||--o{ execution_sources : cites

    resource_permissions }o--|| users : "user grants"
    resource_permissions }o--|| teams : "team grants"

    evaluation_datasets ||--o{ evaluation_runs : evaluated_by
    organizations ||--o{ usage_records : accumulates
```

## Table groups

**Identity & orgs** — `users` (email unique, bcrypt hash, `is_platform_admin`),
`organizations` (`type: personal|organization` — a personal workspace IS a tenant),
`organization_members` (unique org+user, role), `teams`, `team_members`,
`resource_permissions` (polymorphic grants, unique on resource+principal+permission),
`refresh_tokens` (sha256 hash, rotation, revocation).

**Knowledge** — `knowledge_bases` (tenant, owner, visibility, chunking JSONB, embedding profile),
`documents` (storage key, checksum, status machine pending→processing→indexed/failed),
`document_versions`, `document_chunks` (content, page, heading, token_count — the citation
source of truth), `ingestion_jobs` (progress, retries).

**Assistants** — `assistants` (system prompt, default configuration JSONB),
`assistant_knowledge_bases` (explicit attach list), `assistant_tool_permissions`.

**Conversations** — `conversations`, `messages` (role, content, token usage),
`conversation_configurations` (**append-only versioned config** — every PUT creates the next
version), `executions` (status, **configuration snapshot**, agent state, usage),
`execution_events` (monotonic sequence_number per execution — reconnect replay),
`execution_sources` (document/chunk + retrieval + rerank scores).

**Platform** — `tools` (registry), `audit_logs` (indexed by tenant+time),
`usage_records` (per-execution token accounting), `embedding_profiles` / `model_profiles` /
`reranker_profiles` (environment-seeded defaults), `evaluation_datasets` / `evaluation_runs`.

## Migrations

Two modes, explicitly:

- **Dev/bootstrap (default)**: API startup runs idempotent `Base.metadata.create_all`. New
  columns on existing tables require dropping the dev volume or an Alembic migration.
- **Formal (production)**: Alembic is fully wired (`services/api/alembic.ini`, async `env.py`
  bound to `Base.metadata`). Generate and apply:

```bash
docker compose exec api alembic revision --autogenerate -m "init"
docker compose exec api alembic upgrade head
```

Rationale in ADR-0007.

## Indexing notes

- `execution_events (execution_id, sequence_number)` — replay query path.
- `resource_permissions` has `ix_resource_lookup` + `ix_principal_lookup` — the two grant
  resolution directions.
- `document_chunks (document_id, chunk_index)` — ordered chunk fetch for citations.
- Qdrant payload indexes mirror tenant/KB/document/version for filtered search (see
  architecture doc).
