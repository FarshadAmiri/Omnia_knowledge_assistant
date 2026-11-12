/** Central react-query key factory — keeps invalidation consistent. */
export const qk = {
  me: ["me"] as const,

  organizations: ["organizations"] as const,
  organization: (id: string) => ["organizations", id] as const,
  orgMembers: (id: string) => ["organizations", id, "members"] as const,
  teams: (orgId: string) => ["organizations", orgId, "teams"] as const,
  teamMembers: (teamId: string) => ["teams", teamId, "members"] as const,

  knowledgeBases: (filters?: Record<string, unknown>) => ["knowledge-bases", filters ?? {}] as const,
  knowledgeBase: (id: string) => ["knowledge-bases", id] as const,
  kbPermissions: (id: string) => ["knowledge-bases", id, "permissions"] as const,

  documents: (filters: Record<string, unknown>) => ["documents", filters] as const,
  document: (id: string) => ["documents", id] as const,
  documentVersions: (id: string) => ["documents", id, "versions"] as const,
  documentChunks: (id: string, page: number) => ["documents", id, "chunks", page] as const,

  search: (request: unknown) => ["search", request] as const,

  assistants: (orgId?: string) => ["assistants", orgId ?? null] as const,
  assistant: (id: string) => ["assistants", id] as const,

  conversations: (filters?: Record<string, unknown>) => ["conversations", filters ?? {}] as const,
  conversation: (id: string) => ["conversations", id] as const,
  messages: (id: string) => ["conversations", id, "messages"] as const,
  configuration: (id: string) => ["conversations", id, "configuration"] as const,
  configurationVersions: (id: string) => ["conversations", id, "configurations"] as const,

  executions: (filters?: Record<string, unknown>) => ["executions", filters ?? {}] as const,
  execution: (id: string) => ["executions", id] as const,
  executionEvents: (id: string) => ["executions", id, "events"] as const,
  executionSources: (id: string) => ["executions", id, "sources"] as const,
  executionTrace: (id: string) => ["executions", id, "trace"] as const,

  memories: (filters?: Record<string, unknown>) => ["memories", filters ?? {}] as const,

  tools: ["tools"] as const,

  analyticsOverview: ["analytics", "overview"] as const,
  analyticsUsage: (days: number) => ["analytics", "usage", days] as const,

  adminUsers: (query: string, page: number) => ["admin", "users", { query, page }] as const,
  auditLogs: (limit: number) => ["admin", "audit-logs", limit] as const,
  orgUsage: (orgId: string) => ["admin", "orgs", orgId, "usage"] as const,

  evaluationRuns: (limit: number) => ["admin", "evaluations", "runs", limit] as const,
  evaluationRun: (id: string) => ["admin", "evaluations", "runs", id] as const,
};

/** Top-level query key prefixes invalidated when the active organization changes. */
export const ORG_SCOPED_KEY_PREFIXES: string[] = [
  "knowledge-bases",
  "assistants",
  "conversations",
  "executions",
  "analytics",
  "admin",
  "organizations",
  "documents",
  "tools",
];
