/**
 * NEXUS API contract types — mirrors docs/api-contract.md exactly,
 * extended with the v2 addendum (docs/api-contract-v2.md).
 * All IDs are UUID strings, timestamps ISO-8601 UTC.
 */

// ── Auth ────────────────────────────────────────────────────────────────────

export type Tokens = {
  access_token: string;
  token_type: "bearer";
  expires_in: number;
  refresh_token: string;
};

export type User = {
  id: string;
  email: string;
  full_name: string;
  is_active: boolean;
  is_platform_admin: boolean;
  created_at: string;
};

export type Organization = {
  id: string;
  name: string;
  slug: string;
  type: "personal" | "organization";
  status: string;
  created_at: string;
};

export type Membership = {
  organization: Organization;
  role: string;
  job_title?: string | null;
  responsibilities?: string | null;
};

export type AuthSession = {
  user: User;
  tokens: Tokens;
};

export type MeResponse = {
  user: User;
  memberships: Membership[];
};

export type Role = "platform_admin" | "org_admin" | "kb_manager" | "team_manager" | "member";

// ── Pagination ──────────────────────────────────────────────────────────────

export type Paginated<T> = {
  items: T[];
  total: number;
  page: number;
  page_size: number;
};

// ── Knowledge Bases ─────────────────────────────────────────────────────────

export type ChunkingConfig = {
  strategy: "recursive" | "fixed" | "structure";
  chunk_size: number;
  chunk_overlap: number;
};

export type EmbeddingProfile = {
  id: string;
  name: string;
  model: string;
  dimensions: number;
};

export type KnowledgeBase = {
  id: string;
  tenant_id: string;
  name: string;
  description: string | null;
  owner_id: string;
  visibility: "private" | "organization";
  status: "active" | "indexing" | "disabled";
  embedding_profile: EmbeddingProfile | null;
  chunking: ChunkingConfig;
  document_count: number;
  total_chunks: number;
  my_permissions: string[]; // e.g. ["read", "upload", "manage"]
  created_at: string;
  updated_at: string;
};

export type KbPermission = {
  id: string;
  principal_type: "user" | "team";
  principal_id: string;
  principal_name: string;
  permission: string;
  created_at: string;
};

// ── Documents ───────────────────────────────────────────────────────────────

export type DocumentStatus = "pending" | "processing" | "indexed" | "failed";
export type IngestionJobStatus = "queued" | "running" | "completed" | "failed";

export type Document = {
  id: string;
  knowledge_base_id: string;
  tenant_id: string;
  filename: string;
  mime_type: string;
  file_size: number;
  status: DocumentStatus;
  current_version: number;
  error_message: string | null;
  metadata: Record<string, unknown>;
  uploaded_by: string;
  created_at: string;
  updated_at: string;
  job: {
    id: string;
    status: IngestionJobStatus;
    progress: number;
    error_message: string | null;
  } | null;
};

export type Chunk = {
  id: string;
  document_id: string;
  chunk_index: number;
  page_number: number | null;
  heading: string | null;
  content: string;
  token_count: number;
  metadata: Record<string, unknown>;
};

export type DocumentVersion = {
  id: string;
  version_number: number;
  processing_status: string;
  created_at: string;
};

// ── Retrieval / Search ──────────────────────────────────────────────────────

export type SearchMode = "dense" | "sparse" | "hybrid";

export type SearchRequest = {
  query: string;
  knowledge_base_ids: string[];
  mode: SearchMode;
  top_k?: number;
  similarity_threshold?: number;
  hybrid_alpha?: number;
  reranking_enabled?: boolean;
  final_top_k?: number;
};

export type SearchResult = {
  chunk_id: string;
  document_id: string;
  document_filename: string;
  knowledge_base_id: string;
  score: number;
  rerank_score: number | null;
  page_number: number | null;
  heading: string | null;
  content: string;
  metadata: Record<string, unknown>;
};

export type SearchResponse = { results: SearchResult[] };

// ── Assistants ──────────────────────────────────────────────────────────────

export type AssistantTool = {
  tool_id: string;
  enabled: boolean;
};

export type Assistant = {
  id: string;
  tenant_id: string;
  name: string;
  description: string | null;
  owner_id: string;
  visibility: "private" | "organization";
  system_prompt: string | null;
  status: "active" | "disabled";
  default_configuration: ConversationConfig | null;
  knowledge_base_ids: string[];
  tools: AssistantTool[];
  my_permissions: string[];
  created_at: string;
  updated_at: string;
};

export type Tool = {
  id: string;
  name: string;
  description: string;
  tool_type: string;
  server_name: string;
  enabled: boolean;
  allowed_for_me: boolean;
};

// ── Conversations ───────────────────────────────────────────────────────────

export type RetrievalConfig = {
  mode: SearchMode;
  knowledge_base_ids: string[];
  document_ids: string[]; // v2 — optional pinning to specific documents (must belong to selected KBs)
  top_k: number; // 1..50
  similarity_threshold: number; // 0..1
  hybrid_alpha: number; // 0..1
  reranking_enabled: boolean;
  final_top_k: number; // 1..20 (<= top_k)
  query_expansion: boolean; // v2 — LLM sub-query expansion
  rag_fusion: boolean; // v2 — retrieve per sub-query + cross-query RRF fusion (implies expansion)
};

export type AgentsConfig = {
  dynamic_routing: boolean;
  query_decomposition: boolean;
  allow_crew_research: boolean;
  max_iterations: number; // 1..10
  max_parallel_tasks: number; // 1..5
};

export type HumanInTheLoopConfig = {
  enabled: boolean;
  max_clarifications: number | null; // v2 — null max = unlimited
  allow_stop_asking: boolean;
};

export type CacheConfig = {
  semantic_enabled: boolean;
  similarity_threshold: number; // 0..1
};

export type ToolsConfig = {
  web_search_enabled: boolean;
  web_fetch_enabled: boolean;
  calculator_enabled: boolean;
  datetime_enabled: boolean;
  spreadsheet_enabled: boolean;
};

export type GenerationConfig = {
  model_profile: string; // "default" for now
  temperature: number; // 0..2
  max_output_tokens: number; // 128..8192
  citation_required: boolean;
  response_style: "concise" | "balanced" | "detailed";
};

export type ConversationConfig = {
  retrieval: RetrievalConfig;
  agents: AgentsConfig;
  human_in_the_loop: HumanInTheLoopConfig; // v2
  cache: CacheConfig; // v2
  tools: ToolsConfig;
  generation: GenerationConfig;
};

export type ConfigurationVersion = {
  configuration: ConversationConfig;
  version: number;
};

export type ConfigurationHistoryEntry = {
  version: number;
  configuration: ConversationConfig;
  created_at: string;
};

export type Conversation = {
  id: string;
  tenant_id: string;
  user_id: string;
  assistant_id: string | null;
  assistant_name: string | null;
  title: string;
  /** Addendum 4 — incognito chats: no summaries, no memory extraction, no title learning. */
  incognito: boolean;
  status: "active" | "archived";
  message_count: number;
  last_message_at: string | null;
  created_at: string;
  updated_at: string;
};

export type MessageRole = "user" | "assistant" | "system";
export type MessageStatus = "completed" | "streaming" | "failed";

export type Message = {
  id: string;
  conversation_id: string;
  role: MessageRole;
  content: string;
  status: MessageStatus;
  citations: Citation[];
  token_usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  } | null;
  created_at: string;
};

export type Citation = {
  index: number;
  document_id: string;
  chunk_id: string;
  knowledge_base_id: string;
  document_filename: string;
  page_number: number | null;
  excerpt: string;
  score: number;
  /** v2 — web-search evidence: url + type "web" (document_id/chunk_id are "" for those). */
  url?: string | null;
  type?: "document" | "web";
};

// ── Memories (Addendum 4 — GET/PATCH/DELETE /memories, own memories only) ───

export type MemorySource = "extracted" | "manual";

export type MemoryItem = {
  id: string;
  content: string;
  source: MemorySource;
  conversation_id: string;
  created_at: string;
  updated_at: string;
};

// ── Executions ──────────────────────────────────────────────────────────────

export type ExecutionStatus =
  | "queued"
  | "running"
  | "waiting_input" // v2 — human-in-the-loop pause
  | "completed"
  | "failed"
  | "cancelled";

export type Execution = {
  id: string;
  conversation_id: string;
  user_message_id: string;
  status: ExecutionStatus;
  configuration_snapshot: ConversationConfig;
  error_message: string | null;
  token_usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  } | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
};

export type ResponseConfidence = {
  score: number;
  level: "low" | "medium" | "high";
  basis: {
    citation_coverage: number;
    evidence_sufficient: boolean;
    evidence_chunks: number;
  };
};

export type ExecutionEvent = {
  id: string;
  execution_id: string;
  sequence_number: number;
  event_type: string;
  payload: Record<string, unknown>;
  created_at: string;
};

export type ExecutionSource = {
  document_id: string;
  chunk_id: string;
  document_filename: string;
  page_number: number | null;
  retrieval_score: number;
  rerank_score: number | null;
  excerpt: string;
};

// ── Human-in-the-loop clarification (v2) ────────────────────────────────────

/** POST /executions/{id}/clarify — 409 if the execution is not waiting_input. */
export type ClarifyRequest = {
  answer: string;
  stop_asking?: boolean;
};

/** Contract: 200 Execution (status becomes "queued"; a new agent job resumes it). */
export type ClarifyResponse = Execution;

// ── Execution trace (v2 — GET /executions/{id}/trace) ───────────────────────

export type TokenUsage = {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
};

export type TraceExecutionInfo = {
  id: string;
  status: ExecutionStatus;
  error_message: string | null;
  token_usage: TokenUsage | null;
  started_at: string | null;
  completed_at: string | null;
};

export type TraceAgentState = {
  clarifications: { question: string; answer?: string | null; status: string }[];
  stop_asking: boolean;
};

export type TraceClassification = {
  intent: string;
  complexity: string;
  reasoning: string;
  decomposed: boolean;
} | null;

export type TraceCacheStage = {
  type: "cache";
  hit: boolean;
  similarity?: number | null;
  threshold?: number | null;
};

export type TraceRetrievalStage = {
  type: "retrieval";
  stage_id: string;
  query: string;
  kb_ids: string[];
  mode: string;
  query_expansion: boolean;
  rag_fusion: boolean;
  pinned_document_ids: string[];
  sources_count?: number | null;
  duration_ms?: number | null;
  reranked?: boolean | null;
  fused?: boolean | null;
  queries_used?: string[] | null;
};

export type TraceToolStage = {
  type: "tool";
  tool_call_id: string;
  tool: string;
  arguments: Record<string, unknown>;
  ok?: boolean | null;
  duration_ms?: number | null;
  summary?: string | null;
};

export type TraceCrewStage = {
  type: "crew";
  agents: string[];
  events: { type: string; data: Record<string, unknown> }[];
};

export type TraceEvidenceEvaluationStage = {
  type: "evidence_evaluation";
  sufficient: boolean;
  reasoning: string;
  gaps: string[];
  iteration: number;
};

export type TraceClarificationStage = {
  type: "clarification";
  direction: "requested" | "answered" | "skipped";
  question?: string;
  answer?: string | null;
  reason?: string;
  encounter?: number;
  count?: number;
  stop_asking?: boolean;
};

export type TraceStage =
  | TraceCacheStage
  | TraceRetrievalStage
  | TraceToolStage
  | TraceCrewStage
  | TraceEvidenceEvaluationStage
  | TraceClarificationStage;

export type TraceEvidence = {
  document_filename: string;
  page_number: number | null;
  excerpt: string;
  retrieval_score: number;
  rerank_score: number | null;
};

export type TraceValidation = {
  any_cited: boolean;
  all_valid: boolean;
  invalid_citations: number[];
  citations_resolved: number;
  confidence?: number;
  confidence_level?: 'low' | 'medium' | 'high';
  confidence_basis?: {
    citation_coverage: number;
    evidence_sufficient: boolean;
    evidence_chunks: number;
  };
} | null;

export type TraceCacheSummary = {
  hit: boolean;
  similarity?: number | null;
  threshold?: number | null;
  cached_at?: string | null;
  query?: string | null;
} | null;

export type TraceTimelineEntry = {
  seq: number;
  type: string;
  ts: string | null;
  data: Record<string, unknown>;
  confidence?: number;
  confidence_level?: "low" | "medium" | "high";
  confidence_basis?: {
    citation_coverage: number;
    evidence_sufficient: boolean;
    evidence_chunks: number;
  };
};

export type ExecutionTrace = {
  execution: TraceExecutionInfo;
  configuration: ConversationConfig;
  agent_state: TraceAgentState;
  classification: TraceClassification;
  plan: PlanStep[] | null;
  stages: TraceStage[];
  evidence: TraceEvidence[];
  validation: TraceValidation;
  cache: TraceCacheSummary;
  clarifications: { question: string; answer?: string | null; status: string }[];
  timings: { retrieval_ms: number | null; tools_ms: number | null; events_count: number };
  usage: TokenUsage | null;
  timeline: TraceTimelineEntry[];
};

// ── WebSocket envelope (docs/ws-protocol.md) ────────────────────────────────

export type WsEnvelope = {
  v?: number;
  type: string;
  execution_id?: string;
  seq?: number;
  ts?: string;
  data?: Record<string, unknown>;
};

// ── Agent stage / plan payload shapes (ws-protocol.md) ──────────────────────

export type AgentStage =
  | "understanding"
  | "planning"
  | "retrieval"
  | "tools"
  | "evaluation"
  | "generation"
  | "validation"
  | "finalizing";

export type PlanStep = {
  id: string;
  type: "rag_retrieval" | "web_search" | "web_fetch" | "tool" | "analysis";
  description: string;
  query?: string;
  kb_ids?: string[];
};

// ── Tools ───────────────────────────────────────────────────────────────────

// Tool type defined in the Assistants section above.

// ── Analytics ───────────────────────────────────────────────────────────────

export type DailyUsage = {
  date: string;
  executions: number;
  tokens: number;
};

export type TopKnowledgeBase = {
  knowledge_base_id: string;
  name: string;
  queries: number;
};

export type AnalyticsOverview = {
  documents: number;
  knowledge_bases: number;
  conversations: number;
  executions: number;
  total_tokens_30d: number;
  executions_by_status: Record<string, number>;
  daily_usage: DailyUsage[];
  top_knowledge_bases: TopKnowledgeBase[];
};

// ── Admin ───────────────────────────────────────────────────────────────────

export type AuditLog = {
  id: string;
  tenant_id: string;
  actor_id: string;
  actor_email: string;
  action: string;
  resource_type: string;
  resource_id: string;
  metadata: Record<string, unknown>;
  created_at: string;
};

export type OrgUsageSummary = {
  documents?: number;
  knowledge_bases?: number;
  conversations?: number;
  executions?: number;
  tokens_30d?: number;
} & Record<string, unknown>;

// ── Admin — user management (v2, platform_admin only) ───────────────────────

export type CreateAdminUserBody = {
  email: string;
  password: string;
  full_name: string;
  is_platform_admin?: boolean;
};

/**
 * POST /organizations/{id}/members with account creation (Addendum 3) —
 * how org admins create users for their organization without
 * platform-admin rights. Never sends is_platform_admin.
 */
export type CreateOrgUserBody = {
  email: string;
  role: string;
  create_account: true;
  full_name: string;
  password: string;
};

export type UpdateAdminUserBody = {
  full_name?: string;
  is_active?: boolean;
  password?: string;
  is_platform_admin?: boolean;
};

export type SetOrgRoleBody = {
  organization_id: string;
  role: string;
};

/** PATCH /admin/users/{id}/org-role → {user_id, organization_id, role} */
export type OrgRoleAssignment = {
  user_id: string;
  organization_id: string;
  role: string;
};

// ── Admin — RAG pipeline evaluation (v2, platform_admin only) ───────────────

export type EvaluationJudgeConfig = {
  base_url: string;
  model: string;
  api_key?: string;
};

export type StartEvaluationBody = {
  kb_id: string;
  num_questions: number; // 2..12
  settings: RetrievalConfig;
  include_generation: boolean;
  judge?: EvaluationJudgeConfig;
};

/** POST /admin/evaluations/runs → 202 */
export type StartEvaluationResponse = {
  run_id: string;
  dataset_id: string;
  status: "running";
};

export type EvaluationRunSummary = {
  id: string;
  dataset_name: string;
  kb_ids: string[];
  mode: string;
  top_k: number;
  status: "running" | "completed" | "failed";
  question_count: number;
  recall_at_k: number | null;
  mrr: number | null;
  ndcg_at_k: number | null;
  created_by: string;
  created_at: string;
};

export type EvaluationRetrievalMetrics = {
  recall_at_k: number;
  precision_at_k: number;
  mrr: number;
  ndcg_at_k: number;
  note: string;
};

export type EvaluationSpeedMetrics = {
  retrieval_ms_mean: number;
  retrieval_ms_p50: number;
  retrieval_ms_p95: number;
};

export type EvaluationJudgeScore = {
  faithfulness: number;
  relevance: number;
  rationale: string;
  model: string;
};

export type EvaluationPerQuestion = {
  question: string;
  difficulty: string;
  type: string;
  expected_doc: string;
  keywords: string[];
  hit: boolean;
  recall: number;
  mrr: number;
  ndcg: number;
  precision: number;
  retrieval_ms: number;
  queries_used: string[];
  fused: boolean;
  top_sources: { document_filename: string; score: number }[];
  answer_excerpt?: string | null;
  answer_ms?: number | null;
  judge?: EvaluationJudgeScore | null;
  judge_error?: string | null;
  generation_error?: string | null;
};

export type EvaluationInferenceQuality = {
  faithfulness_mean?: number;
  relevance_mean?: number;
  scored_answers?: number;
  note: string;
};

export type EvaluationResults = {
  question_count: number;
  retrieval: EvaluationRetrievalMetrics;
  speed: EvaluationSpeedMetrics;
  inference_quality: EvaluationInferenceQuality;
  per_question: EvaluationPerQuestion[];
};

export type EvaluationRunDetail = {
  id: string;
  dataset_name: string;
  status: "running" | "completed" | "failed";
  mode: string;
  top_k: number;
  created_by: string;
  created_at: string;
  results: EvaluationResults | null;
  error_message?: string | null;
};

// ── Organizations & Teams ───────────────────────────────────────────────────

export type OrgMember = {
  id: string;
  user: User;
  role: string;
  joined_at: string;
};

export type Team = {
  id: string;
  organization_id: string;
  name: string;
  description: string | null;
  member_count: number;
};

export type TeamMember = {
  id: string;
  user: User;
};
