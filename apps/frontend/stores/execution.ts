"use client";

import { create } from "zustand";
import type { AgentStage, Citation, PlanStep, WsEnvelope } from "@/types/api";

const MAX_EVENTS = 200;

export type TokenUsage = {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
};

export type ExecEvent = {
  seq: number;
  type: string;
  data: Record<string, unknown>;
  ts: string | null;
};

export type RuntimeStatus =
  | "connecting"
  | "queued"
  | "running"
  | "waiting_input"
  | "completed"
  | "failed"
  | "cancelled";
export type SocketStatus = "idle" | "connecting" | "open" | "closed";

export type RetrievalRecord = {
  stageId: string;
  query: string;
  kbIds: string[];
  mode: string;
  queryExpansion: boolean;
  ragFusion: boolean;
  pinnedDocumentIds: string[];
  sourcesCount: number | null;
  durationMs: number | null;
  reranked: boolean | null;
  fused: boolean | null;
  queriesUsed: string[];
  done: boolean;
};

export type ToolCallRecord = {
  toolCallId: string;
  tool: string;
  args: Record<string, unknown> | null;
  ok: boolean | null;
  durationMs: number | null;
  summary: string | null;
};

export type EvidenceRecord = {
  sufficient: boolean | null;
  reasoning: string | null;
  gaps: string[];
  iteration: number | null;
};

export type ClassificationRecord = {
  intent: string | null;
  complexity: string | null;
  reasoning: string | null;
  decomposed: boolean | null;
};

export type CrewRecord = {
  crew: string | null;
  agents: string[];
  progress: string[];
  summary: string | null;
  durationMs: number | null;
};

/** clarification.requested payload — the execution parks in waiting_input. */
export type WaitingQuestionRecord = {
  question: string;
  reason: string | null;
  encounter: number | null;
  max: number | null;
  /** False only when the event explicitly says so. */
  canStopAsking: boolean;
};

export type ClarificationRecord = {
  question: string;
  answer: string | null;
  status: "requested" | "answered" | "skipped";
};

export type CacheCheckRecord = {
  hit: boolean;
  similarity: number | null;
  threshold: number | null;
  cachedAt: string | null;
  query: string | null;
};

export type ExecutionRuntime = {
  id: string;
  conversationId: string | null;
  socketStatus: SocketStatus;
  status: RuntimeStatus;
  stage: AgentStage | null;
  stageMessage: string | null;
  streaming: boolean;
  streamed: string;
  citations: Citation[];
  usage: TokenUsage | null;
  events: ExecEvent[];
  classification: ClassificationRecord | null;
  plan: PlanStep[];
  doneStepIds: string[];
  retrievals: RetrievalRecord[];
  toolCalls: ToolCallRecord[];
  evidence: EvidenceRecord[];
  crew: CrewRecord | null;
  cacheCheck: CacheCheckRecord | null;
  waitingQuestion: WaitingQuestionRecord | null;
  clarifications: ClarificationRecord[];
  messageId: string | null;
  operationalErrors: string[];
  errorMessage: string | null;
  lastSeq: number;
  startedAtMs: number | null;
  finishedAtMs: number | null;
};

export function isTerminalStatus(status: RuntimeStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

// Safe field extractors — payloads are Record<string, unknown>.
function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function bool(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}
function strArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function emptyRuntime(id: string, conversationId: string | null): ExecutionRuntime {
  return {
    id,
    conversationId,
    socketStatus: "idle",
    status: "connecting",
    stage: null,
    stageMessage: null,
    streaming: false,
    streamed: "",
    citations: [],
    usage: null,
    events: [],
    classification: null,
    plan: [],
    doneStepIds: [],
    retrievals: [],
    toolCalls: [],
    evidence: [],
    crew: null,
    cacheCheck: null,
    waitingQuestion: null,
    clarifications: [],
    messageId: null,
    operationalErrors: [],
    errorMessage: null,
    lastSeq: 0,
    startedAtMs: null,
    finishedAtMs: null,
  };
}

type ExecutionStore = {
  runtimes: Record<string, ExecutionRuntime>;
  begin: (executionId: string, conversationId: string | null) => void;
  setSocketStatus: (executionId: string, status: SocketStatus) => void;
  applyEnvelope: (env: WsEnvelope) => void;
  /** Optimistically drop the pending clarification after POST .../clarify succeeds. */
  resolveWaiting: (executionId: string) => void;
  clear: (executionId: string) => void;
};

function updateRuntime(
  state: ExecutionStore,
  id: string,
  updater: (r: ExecutionRuntime) => ExecutionRuntime,
): Partial<ExecutionStore> {
  const current = state.runtimes[id] ?? emptyRuntime(id, null);
  return { runtimes: { ...state.runtimes, [id]: updater(current) } };
}

function pushEvent(r: ExecutionRuntime, env: WsEnvelope): ExecEvent[] {
  const event: ExecEvent = {
    seq: typeof env.seq === "number" ? env.seq : r.lastSeq + 1,
    type: env.type,
    data: env.data ?? {},
    ts: env.ts ?? null,
  };
  const next = [...r.events, event];
  return next.length > MAX_EVENTS ? next.slice(next.length - MAX_EVENTS) : next;
}

export const useExecutionStore = create<ExecutionStore>()((set) => ({
  runtimes: {},

  begin: (executionId, conversationId) =>
    set((state) => ({
      runtimes: {
        ...state.runtimes,
        [executionId]: state.runtimes[executionId] ?? emptyRuntime(executionId, conversationId),
      },
    })),

  setSocketStatus: (executionId, status) =>
    set((state) => updateRuntime(state, executionId, (r) => ({ ...r, socketStatus: status }))),

  resolveWaiting: (executionId) =>
    set((state) => updateRuntime(state, executionId, (r) => ({ ...r, waitingQuestion: null }))),

  clear: (executionId) =>
    set((state) => {
      const next = { ...state.runtimes };
      delete next[executionId];
      return { runtimes: next };
    }),

  applyEnvelope: (env) =>
    set((state) => {
      const id = env.execution_id ?? "";
      if (!id) return state;
      const seq = typeof env.seq === "number" ? env.seq : null;
      const data = env.data ?? {};
      const now = Date.now();

      return updateRuntime(state, id, (r) => {
        const base: ExecutionRuntime = {
          ...r,
          events: pushEvent(r, env),
          lastSeq: seq !== null ? Math.max(r.lastSeq, seq) : r.lastSeq,
        };

        switch (env.type) {
          case "execution.started":
            return { ...base, status: "running", startedAtMs: base.startedAtMs ?? now };

          case "execution.status": {
            const status = str(data.status);
            if (!status) return base;
            if (
              status === "queued" ||
              status === "running" ||
              status === "waiting_input" ||
              status === "completed" ||
              status === "failed" ||
              status === "cancelled"
            ) {
              return {
                ...base,
                status: status as RuntimeStatus,
                startedAtMs: status === "running" ? (base.startedAtMs ?? now) : base.startedAtMs,
              };
            }
            return base;
          }

          case "agent.status": {
            const stage = str(data.stage);
            const valid: AgentStage[] = [
              "understanding",
              "planning",
              "retrieval",
              "tools",
              "evaluation",
              "generation",
              "validation",
              "finalizing",
            ];
            return {
              ...base,
              stage: stage && (valid as string[]).includes(stage) ? (stage as AgentStage) : base.stage,
              stageMessage: str(data.message),
            };
          }

          case "query.classified":
            return {
              ...base,
              classification: {
                intent: str(data.intent),
                complexity: str(data.complexity),
                reasoning: str(data.reasoning),
                decomposed: bool(data.decomposed),
              },
            };

          case "plan.created": {
            const steps = Array.isArray(data.steps)
              ? (data.steps as PlanStep[]).filter(
                  (s): s is PlanStep =>
                    typeof s === "object" && s !== null &&
                    typeof (s as PlanStep).id === "string" &&
                    typeof (s as PlanStep).description === "string",
                )
              : [];
            return { ...base, plan: steps };
          }

          case "retrieval.started": {
            const stageId = str(data.stage_id) ?? crypto.randomUUID();
            const record: RetrievalRecord = {
              stageId,
              query: str(data.query) ?? "",
              kbIds: strArray(data.kb_ids),
              mode: str(data.mode) ?? "hybrid",
              queryExpansion: data.query_expansion === true,
              ragFusion: data.rag_fusion === true,
              pinnedDocumentIds: strArray(data.pinned_document_ids),
              sourcesCount: null,
              durationMs: null,
              reranked: null,
              fused: null,
              queriesUsed: [],
              done: false,
            };
            return { ...base, retrievals: [...base.retrievals, record] };
          }

          case "retrieval.completed": {
            const stageId = str(data.stage_id);
            const retrievals = base.retrievals.map((rec) =>
              rec.stageId === stageId
                ? {
                    ...rec,
                    done: true,
                    sourcesCount: num(data.sources_count),
                    durationMs: num(data.duration_ms),
                    reranked: bool(data.reranked),
                    fused: bool(data.fused),
                    queriesUsed: strArray(data.queries_used),
                  }
                : rec,
            );
            const doneStepIds = stageId ? [...base.doneStepIds, stageId] : base.doneStepIds;
            return { ...base, retrievals, doneStepIds };
          }

          case "tool.started": {
            const record: ToolCallRecord = {
              toolCallId: str(data.tool_call_id) ?? crypto.randomUUID(),
              tool: str(data.tool) ?? "tool",
              args: typeof data.arguments === "object" && data.arguments !== null
                ? (data.arguments as Record<string, unknown>)
                : null,
              ok: null,
              durationMs: null,
              summary: null,
            };
            return { ...base, toolCalls: [...base.toolCalls, record] };
          }

          case "tool.completed": {
            const toolCallId = str(data.tool_call_id);
            const toolCalls = base.toolCalls.map((rec) =>
              rec.toolCallId === toolCallId
                ? { ...rec, ok: bool(data.ok), durationMs: num(data.duration_ms), summary: str(data.summary) }
                : rec,
            );
            const doneStepIds = toolCallId ? [...base.doneStepIds, toolCallId] : base.doneStepIds;
            return { ...base, toolCalls, doneStepIds };
          }

          case "crew.started":
            return {
              ...base,
              crew: {
                crew: str(data.crew),
                agents: strArray(data.agents),
                progress: [],
                summary: null,
                durationMs: null,
              },
            };

          case "crew.progress": {
            const message = str(data.message) ?? str(data.agent);
            return {
              ...base,
              crew: base.crew
                ? { ...base.crew, progress: message ? [...base.crew.progress, message] : base.crew.progress }
                : base.crew,
            };
          }

          case "crew.completed":
            return {
              ...base,
              crew: base.crew
                ? { ...base.crew, summary: str(data.summary), durationMs: num(data.duration_ms) }
                : base.crew,
            };

          case "cache.checked":
            return {
              ...base,
              cacheCheck: {
                hit: data.hit === true,
                similarity: num(data.similarity),
                threshold: num(data.threshold),
                cachedAt: str(data.cached_at),
                query: str(data.query),
              },
            };

          case "clarification.requested": {
            const waitingQuestion: WaitingQuestionRecord = {
              question: str(data.question) ?? "",
              reason: str(data.reason),
              encounter: num(data.encounter),
              max: num(data.max),
              canStopAsking: data.can_stop_asking !== false,
            };
            const clarifications: ClarificationRecord[] = [
              ...base.clarifications,
              { question: waitingQuestion.question, answer: null, status: "requested" },
            ];
            return { ...base, waitingQuestion, clarifications };
          }

          case "clarification.answered": {
            const answer = str(data.last_answer);
            const pendingIndex = base.clarifications.findIndex((c) => c.status === "requested");
            const clarifications =
              pendingIndex >= 0
                ? base.clarifications.map((c, i) =>
                    i === pendingIndex ? { ...c, answer, status: "answered" as const } : c,
                  )
                : [
                    ...base.clarifications,
                    { question: base.waitingQuestion?.question ?? "", answer, status: "answered" as const },
                  ];
            return { ...base, waitingQuestion: null, clarifications };
          }

          case "clarification.skipped": {
            const pendingIndex = base.clarifications.findIndex((c) => c.status === "requested");
            const clarifications =
              pendingIndex >= 0
                ? base.clarifications.map((c, i) =>
                    i === pendingIndex ? { ...c, status: "skipped" as const } : c,
                  )
                : [...base.clarifications, { question: "", answer: null, status: "skipped" as const }];
            return { ...base, waitingQuestion: null, clarifications };
          }

          case "execution.waiting_input":
            // Non-terminal — the execution is parked awaiting clarification input.
            return { ...base, status: "waiting_input" };

          case "evidence.evaluated": {
            const record: EvidenceRecord = {
              sufficient: bool(data.sufficient),
              reasoning: str(data.reasoning),
              gaps: strArray(data.gaps),
              iteration: num(data.iteration),
            };
            return { ...base, evidence: [...base.evidence, record] };
          }

          case "usage.updated":
            return {
              ...base,
              usage: {
                prompt_tokens: num(data.prompt_tokens) ?? 0,
                completion_tokens: num(data.completion_tokens) ?? 0,
                total_tokens: num(data.total_tokens) ?? 0,
              },
            };

          case "response.started":
            return { ...base, streaming: true, stage: "generation" };

          case "response.token":
            return { ...base, streamed: base.streamed + (str(data.content) ?? "") };

          case "response.completed":
            return { ...base, streaming: false, messageId: str(data.message_id) ?? base.messageId };

          case "citations.resolved": {
            const citations = Array.isArray(data.citations)
              ? (data.citations as Citation[]).filter(
                  (c): c is Citation =>
                    typeof c === "object" && c !== null && typeof (c as Citation).index === "number",
                )
              : [];
            return { ...base, citations };
          }

          case "execution.completed":
            return {
              ...base,
              status: "completed",
              streaming: false,
              waitingQuestion: null,
              messageId: str(data.message_id) ?? base.messageId,
              finishedAtMs: now,
            };

          case "execution.failed":
            return {
              ...base,
              status: "failed",
              streaming: false,
              waitingQuestion: null,
              errorMessage: str(data.error) ?? "Execution failed.",
              finishedAtMs: now,
            };

          case "execution.cancelled":
            return { ...base, status: "cancelled", streaming: false, waitingQuestion: null, finishedAtMs: now };

          case "error": {
            const message = str(data.message) ?? "Operational error.";
            return { ...base, operationalErrors: [...base.operationalErrors, message].slice(-10) };
          }

          default:
            return base;
        }
      });
    }),
}));

// ── Selectors ───────────────────────────────────────────────────────────────

export function useExecutionRuntime(executionId: string | null): ExecutionRuntime | null {
  return useExecutionStore((s) => (executionId ? s.runtimes[executionId] ?? null : null));
}

/** Live (non-terminal) runtime for a conversation, if any. */
export function useActiveRuntime(conversationId: string | null): ExecutionRuntime | null {
  const runtimes = useExecutionStore((s) => s.runtimes);
  if (!conversationId) return null;
  const list = Object.values(runtimes).filter((r) => r.conversationId === conversationId);
  return list.find((r) => !isTerminalStatus(r.status)) ?? null;
}
