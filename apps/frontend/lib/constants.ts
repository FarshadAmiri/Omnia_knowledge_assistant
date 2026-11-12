import type { ConversationConfig, AgentStage, PlanStep } from "@/types/api";

export const APP_NAME = "NEXUS";
export const APP_VERSION = "0.1.0";
export const PAGE_SIZE = 25;

/** localStorage key for the persisted auth store. */
export const AUTH_STORAGE_KEY = "nexus-auth";

export function wsBaseUrl(): string {
  if (typeof window === "undefined") return "";
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const env = (process.env.NEXT_PUBLIC_WS_BASE_URL ?? process.env.NEXT_PUBLIC_WS_BASE ?? "").trim();
  if (env) {
    const base = env.replace(/\/+$/, "");
    if (/^wss?:\/\//i.test(base)) return base; // absolute ws(s):// URL
    // relative path (e.g. "/ws" behind nginx) → expand to a full ws URL
    return `${protocol}//${window.location.host}${base.startsWith("/") ? base : `/${base}`}`;
  }
  return `${protocol}//${window.location.host}/ws`;
}

export const DEFAULT_CONFIGURATION: ConversationConfig = {
  retrieval: {
    mode: "hybrid",
    knowledge_base_ids: [],
    document_ids: [],
    top_k: 10,
    similarity_threshold: 0.0,
    hybrid_alpha: 0.5,
    reranking_enabled: false,
    final_top_k: 8,
    query_expansion: true,
    rag_fusion: true,
  },
  agents: {
    dynamic_routing: true,
    query_decomposition: true,
    allow_crew_research: true,
    max_iterations: 5,
    max_parallel_tasks: 3,
  },
  human_in_the_loop: {
    enabled: false,
    max_clarifications: 2,
    allow_stop_asking: true,
  },
  cache: {
    semantic_enabled: false,
    similarity_threshold: 0.92,
  },
  tools: {
    web_search_enabled: false,
    web_fetch_enabled: false,
    calculator_enabled: true,
    datetime_enabled: true,
    spreadsheet_enabled: false,
  },
  generation: {
    model_profile: "default",
    temperature: 0.3,
    max_output_tokens: 4096,
    citation_required: true,
    response_style: "balanced",
  },
};

/**
 * Fill in the v2 config sections for payloads persisted before the addendum
 * (old configuration versions / snapshots) so the UI never reads undefined.
 */
export function withV2Defaults(config: ConversationConfig): ConversationConfig {
  return {
    ...config,
    retrieval: { ...DEFAULT_CONFIGURATION.retrieval, ...config.retrieval },
    human_in_the_loop: {
      ...DEFAULT_CONFIGURATION.human_in_the_loop,
      ...config.human_in_the_loop,
    },
    cache: { ...DEFAULT_CONFIGURATION.cache, ...config.cache },
  };
}

export const RETRIEVAL_MODES = [
  { value: "dense", label: "Dense", hint: "Semantic vector search" },
  { value: "sparse", label: "Sparse", hint: "Keyword / BM25 search" },
  { value: "hybrid", label: "Hybrid", hint: "Semantic + keyword fusion" },
] as const;

export const RESPONSE_STYLES = [
  { value: "concise", label: "Concise" },
  { value: "balanced", label: "Balanced" },
  { value: "detailed", label: "Detailed" },
] as const;

export const CHUNKING_STRATEGIES = [
  { value: "recursive", label: "Recursive", hint: "Split on natural boundaries" },
  { value: "fixed", label: "Fixed", hint: "Fixed-size windows" },
  { value: "structure", label: "Structure", hint: "Respect document structure" },
] as const;

export const ROLES = ["org_admin", "kb_manager", "team_manager", "member"] as const;

export const STAGE_META: Record<AgentStage, { label: string }> = {
  understanding: { label: "Understanding" },
  planning: { label: "Planning" },
  retrieval: { label: "Retrieving" },
  tools: { label: "Running tools" },
  evaluation: { label: "Evaluating evidence" },
  generation: { label: "Generating" },
  validation: { label: "Validating" },
  finalizing: { label: "Finalizing" },
};

export const PLAN_STEP_TYPE_META: Record<PlanStep["type"], { label: string }> = {
  rag_retrieval: { label: "Retrieval" },
  web_search: { label: "Web search" },
  web_fetch: { label: "Web fetch" },
  tool: { label: "Tool" },
  analysis: { label: "Analysis" },
};

export const TERMINAL_EVENT_TYPES = new Set([
  "execution.completed",
  "execution.failed",
  "execution.cancelled",
]);

/** Preset choices for the max-clarifications input (empty → unlimited). */
export const MAX_CLARIFICATIONS_PRESETS: (number | null)[] = [null, 1, 2, 3, 5];

export type NavItem = {
  href: string;
  label: string;
  icon: string;
  adminOnly?: boolean;
};

// Icon names resolved in the sidebar component (keeps this file server-safe).
export const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: "LayoutDashboard" },
  { href: "/chat", label: "Chat", icon: "MessagesSquare" },
  { href: "/knowledge", label: "Knowledge Bases", icon: "LibraryBig" },
  { href: "/assistants", label: "Assistants", icon: "Bot" },
  { href: "/executions", label: "Executions", icon: "Workflow" },
  { href: "/analytics", label: "Analytics", icon: "BarChart3" },
  { href: "/admin", label: "Administration", icon: "ShieldCheck", adminOnly: true },
  { href: "/settings", label: "Settings", icon: "Settings" },
];

export const PAGE_TITLES: Record<string, string> = {
  "/dashboard": "Dashboard",
  "/chat": "Chat",
  "/knowledge": "Knowledge Bases",
  "/assistants": "Assistants",
  "/executions": "Executions",
  "/analytics": "Analytics",
  "/admin": "Administration",
  "/settings": "Settings",
};

export function pageTitleForPath(pathname: string): string {
  if (PAGE_TITLES[pathname]) return PAGE_TITLES[pathname];
  const segment = `/${pathname.split("/").filter(Boolean)[0] ?? ""}`;
  if (PAGE_TITLES[segment]) return PAGE_TITLES[segment];
  return "NEXUS";
}

export const DEMO_HINT = {
  email: "admin@nexus.dev",
  note: "Seeded platform admin — password comes from PLATFORM_ADMIN_PASSWORD in the backend .env",
};
