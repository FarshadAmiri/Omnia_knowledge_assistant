# NEXUS API Contract (v1)

> **Single source of truth** for backend implementation and frontend consumption.
> Base path: `/api/v1`. All bodies are JSON unless noted. All timestamps are ISO-8601 UTC.
> All IDs are UUID strings.

## Conventions

- **Auth**: `Authorization: Bearer <access_token>` on every endpoint except `/auth/*` and health.
- **Errors** (consistent envelope):
  ```json
  { "error": { "code": "forbidden", "message": "Human readable message", "details": {} } }
  ```
  Codes: `unauthorized` (401), `forbidden` (403), `not_found` (404), `validation_error` (422),
  `conflict` (409), `rate_limited` (429), `internal_error` (500).
- **Pagination**: `?page=1&page_size=25` → `{ "items": [...], "total": 120, "page": 1, "page_size": 25 }`
- **List responses** without pagination return a bare JSON array.
- Frontend always calls through the nginx proxy: REST at `/api/v1/...`, WebSocket at `/ws/...`.

## Auth

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/auth/register` | `{email, password, full_name}` | `201 AuthSession` |
| POST | `/auth/login` | `{email, password}` | `200 AuthSession` |
| POST | `/auth/refresh` | `{refresh_token}` | `200 {tokens}` |
| POST | `/auth/logout` | `{refresh_token}` | `204` |
| GET | `/auth/me` | — | `200 {user, memberships}` |

```ts
type Tokens = { access_token: string; token_type: "bearer"; expires_in: number; refresh_token: string };
type User = { id: string; email: string; full_name: string; is_active: boolean; is_platform_admin: boolean; created_at: string };
type Membership = { organization: { id: string; name: string; slug: string; type: "personal" | "organization"; status: string; created_at: string }, role: string };
type AuthSession = { user: User; tokens: Tokens };
// /auth/me → { user: User; memberships: Membership[] }
```

## Organizations & Teams

| Method | Path | Notes |
|---|---|---|
| GET | `/organizations` | Orgs the user belongs to |
| POST | `/organizations` | `{name, slug?}` → creates org, creator becomes `org_admin` |
| GET | `/organizations/{id}` | Org + `my_role` |
| PATCH | `/organizations/{id}` | `{name?, status?}` (org_admin) |
| GET | `/organizations/{id}/members` | `[{id, user: User, role, joined_at}]` |
| POST | `/organizations/{id}/members` | `{email, role}` (org_admin) |
| PATCH | `/organizations/{id}/members/{user_id}` | `{role}` (org_admin) |
| DELETE | `/organizations/{id}/members/{user_id}` | (org_admin) |
| GET | `/organizations/{id}/teams` | `[{id, organization_id, name, description, member_count}]` |
| POST | `/organizations/{id}/teams` | `{name, description?}` |
| DELETE | `/teams/{id}` | team_manager/org_admin |
| GET | `/teams/{id}/members` | `[{id, user: User}]` |
| POST | `/teams/{id}/members` | `{email}` |
| DELETE | `/teams/{id}/members/{user_id}` | |

Roles: `platform_admin`, `org_admin`, `kb_manager`, `team_manager`, `member`.

## Knowledge Bases

| Method | Path | Notes |
|---|---|---|
| GET | `/knowledge-bases?organization_id=&mine=true` | KBs visible to the user |
| POST | `/knowledge-bases` | See body below |
| GET | `/knowledge-bases/{id}` | KB + stats |
| PATCH | `/knowledge-bases/{id}` | `{name?, description?}` |
| DELETE | `/knowledge-bases/{id}` | Cascades documents + vectors |
| GET | `/knowledge-bases/{id}/permissions` | `[{id, principal_type, principal_id, principal_name, permission, created_at}]` |
| POST | `/knowledge-bases/{id}/permissions` | `{principal_type: "user"\|"team", principal_id, permission}` |
| DELETE | `/knowledge-bases/{id}/permissions/{permission_id}` | |

```ts
type KnowledgeBase = {
  id: string; tenant_id: string; name: string; description: string | null;
  owner_id: string; visibility: "private" | "organization"; status: "active" | "indexing" | "disabled";
  embedding_profile: { id: string; name: string; model: string; dimensions: number } | null;
  chunking: { strategy: "recursive" | "fixed" | "structure"; chunk_size: number; chunk_overlap: number };
  document_count: number; total_chunks: number; my_permissions: string[]; // e.g. ["read","upload","manage"]
  created_at: string; updated_at: string;
};
// POST body: { organization_id, name, description?, visibility, chunking?: {...} }
```

## Documents

| Method | Path | Notes |
|---|---|---|
| POST | `/documents/upload` | `multipart/form-data`: `file`, `kb_id`, optional `chunking` (JSON string) → `201 {document}` |
| GET | `/documents?kb_id=&status=&q=&page=` | paginated `{items: Document[], ...}` |
| GET | `/documents/{id}` | Document incl. latest job |
| DELETE | `/documents/{id}` | Removes file, rows, vectors |
| POST | `/documents/{id}/reprocess` | `201 {job}` re-queues ingestion |
| GET | `/documents/{id}/versions` | `[{id, version_number, processing_status, created_at}]` |
| GET | `/documents/{id}/chunks?page=` | paginated chunks |
| GET | `/documents/{id}/download` | 302 redirect to short-lived presigned URL |

```ts
type Document = {
  id: string; knowledge_base_id: string; tenant_id: string;
  filename: string; mime_type: string; file_size: number;
  status: "pending" | "processing" | "indexed" | "failed";
  current_version: number; error_message: string | null;
  metadata: Record<string, unknown>;
  uploaded_by: string; created_at: string; updated_at: string;
  job: { id: string; status: "queued" | "running" | "completed" | "failed"; progress: number; error_message: string | null } | null;
};
type Chunk = { id: string; document_id: string; chunk_index: number; page_number: number | null; heading: string | null; content: string; token_count: number; metadata: Record<string, unknown> };
```

## Retrieval / Search (playground + tests)

```ts
// POST /search
type SearchRequest = {
  query: string;
  knowledge_base_ids: string[];
  mode: "dense" | "sparse" | "hybrid";
  top_k?: number;              // default 10
  similarity_threshold?: number; // default 0.0
  hybrid_alpha?: number;       // 0..1 dense weight, default 0.5
  reranking_enabled?: boolean; // default false
  final_top_k?: number;
};
type SearchResponse = { results: SearchResult[] };
type SearchResult = {
  chunk_id: string; document_id: string; document_filename: string; knowledge_base_id: string;
  score: number; rerank_score: number | null; page_number: number | null; heading: string | null;
  content: string; metadata: Record<string, unknown>;
};
```

## Assistants

| Method | Path | Notes |
|---|---|---|
| GET | `/assistants?organization_id=` | Visible assistants |
| POST | `/assistants` | `{organization_id, name, description?, system_prompt?, visibility, default_configuration?}` |
| GET | `/assistants/{id}` | |
| PATCH | `/assistants/{id}` | `{name?, description?, system_prompt?, status?, default_configuration?}` |
| DELETE | `/assistants/{id}` | |
| PUT | `/assistants/{id}/knowledge-bases` | `{knowledge_base_ids: string[]}` (replaces set; each KB must be authorized) |
| PUT | `/assistants/{id}/tools` | `{tools: [{tool_id: string, enabled: boolean}]}` |

```ts
type Assistant = {
  id: string; tenant_id: string; name: string; description: string | null;
  owner_id: string; visibility: "private" | "organization"; system_prompt: string | null;
  status: "active" | "disabled"; default_configuration: ConversationConfig | null;
  knowledge_base_ids: string[]; tools: { tool_id: string; enabled: boolean }[];
  my_permissions: string[]; created_at: string; updated_at: string;
};
```

## Conversations

| Method | Path | Notes |
|---|---|---|
| GET | `/conversations?assistant_id=&q=` | `[{conversation}]` newest first |
| POST | `/conversations` | `{title?, assistant_id?, organization_id?}` |
| GET | `/conversations/{id}` | |
| PATCH | `/conversations/{id}` | `{title}` |
| DELETE | `/conversations/{id}` | |
| GET | `/conversations/{id}/messages` | `[{message}]` oldest first |
| PUT | `/conversations/{id}/configuration` | `ConversationConfig` (validated + authorized) → `200 {configuration, version}` |
| GET | `/conversations/{id}/configuration` | `{configuration, version}` |
| GET | `/conversations/{id}/configurations` | `[{version, configuration, created_at}]` |

```ts
type RetrievalConfig = {
  mode: "dense" | "sparse" | "hybrid";
  knowledge_base_ids: string[];
  top_k: number;                 // 1..50
  similarity_threshold: number;  // 0..1
  hybrid_alpha: number;          // 0..1
  reranking_enabled: boolean;
  final_top_k: number;           // 1..20
};
type AgentsConfig = {
  dynamic_routing: boolean;
  query_decomposition: boolean;
  allow_crew_research: boolean;  // enable CrewAI deep-research for complex tasks
  max_iterations: number;        // 1..10
  max_parallel_tasks: number;    // 1..5
};
type ToolsConfig = {
  web_search_enabled: boolean;
  web_fetch_enabled: boolean;
  calculator_enabled: boolean;
  datetime_enabled: boolean;
  spreadsheet_enabled: boolean;
};
type GenerationConfig = {
  model_profile: string;         // "default" for now
  temperature: number;           // 0..2
  max_output_tokens: number;     // 128..8192
  citation_required: boolean;
  response_style: "concise" | "balanced" | "detailed";
};
type ConversationConfig = { retrieval: RetrievalConfig; agents: AgentsConfig; tools: ToolsConfig; generation: GenerationConfig };

type Conversation = {
  id: string; tenant_id: string; user_id: string; assistant_id: string | null;
  assistant_name: string | null; title: string; status: "active" | "archived";
  message_count: number; last_message_at: string | null; created_at: string; updated_at: string;
};
type Message = {
  id: string; conversation_id: string; role: "user" | "assistant" | "system";
  content: string; status: "completed" | "streaming" | "failed";
  citations: Citation[]; token_usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number } | null;
  created_at: string;
};
type Citation = {
  index: number; document_id: string; chunk_id: string; knowledge_base_id: string;
  document_filename: string; page_number: number | null; excerpt: string; score: number;
};
```

## Executions

| Method | Path | Notes |
|---|---|---|
| POST | `/executions` | `{conversation_id, content}` → `202 {execution_id, user_message_id, conversation_id}` |
| GET | `/executions?conversation_id=&status=&page=` | paginated |
| GET | `/executions/{id}` | Execution detail |
| POST | `/executions/{id}/cancel` | `200 {execution}` (idempotent) |
| GET | `/executions/{id}/events?after_seq=0` | `{items: ExecutionEvent[], last_seq}` — replay for reconnect |
| GET | `/executions/{id}/sources` | `[{document_id, chunk_id, document_filename, page_number, retrieval_score, rerank_score, excerpt}]` |
| WS | `/ws/executions/{id}?token=&last_seq=0` | See `ws-protocol.md` |

```ts
type Execution = {
  id: string; conversation_id: string; user_message_id: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  configuration_snapshot: ConversationConfig;
  error_message: string | null;
  token_usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number } | null;
  started_at: string | null; completed_at: string | null; created_at: string;
};
type ExecutionEvent = { id: string; execution_id: string; sequence_number: number; event_type: string; payload: Record<string, unknown>; created_at: string };
```

## Tools

`GET /tools` → `[{id, name, description, tool_type, server_name, enabled, allowed_for_me}]`

## Analytics

- `GET /analytics/overview` → `{documents, knowledge_bases, conversations, executions, total_tokens_30d, executions_by_status: Record<string, number>, daily_usage: [{date, executions, tokens}], top_knowledge_bases: [{knowledge_base_id, name, queries}]}`
- `GET /analytics/usage?days=30` → `[{date, executions, tokens}]`

## Admin (platform_admin / org_admin)

- `GET /admin/users?q=&page=` → paginated users
- `PATCH /admin/users/{id}` → `{is_active?}` 
- `GET /admin/audit-logs?limit=` → `[{id, tenant_id, actor_id, actor_email, action, resource_type, resource_id, metadata, created_at}]`
- `GET /admin/organizations/{id}/usage` → per-org usage summary

## Evaluations

- `GET /evaluations/datasets` → `[{id, name, description, question_count}]`
- `POST /evaluations/runs` → `{dataset_id, knowledge_base_ids, mode, top_k}` → `201 {run}` (runs synchronously for now; metrics computed deterministically)
- `GET /evaluations/runs/{id}` → `{id, status, results: {recall_at_k, precision_at_k, mrr, ndcg, per_question: [...]}, created_at}`

## Health

- `GET /healthz` → `{status: "ok"}`
- `GET /readyz` → `{status, checks: {postgres, redis, qdrant, rabbitmq, minio, llm}}` (each boolean)
- `GET /metrics` — Prometheus text format
