"use client";

import {
  Brain,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  Clock,
  Coins,
  Database,
  FlaskConical,
  ListTree,
  Loader2,
  ShieldCheck,
  Users,
  Wrench,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { CollapsibleSection } from "@/components/collapsible-section";
import type { ExecutionEvent, PlanStep } from "@/types/api";
import type { ExecEvent } from "@/stores/execution";
import { PLAN_STEP_TYPE_META } from "@/lib/constants";
import { formatDuration, titleCase } from "@/lib/utils";

export type TimelineEntry = { type: string; data: Record<string, unknown>; ts: string | null };

export function fromRestEvents(events: ExecutionEvent[]): TimelineEntry[] {
  return events.map((e) => ({ type: e.event_type, data: e.payload, ts: e.created_at }));
}

export function fromRuntimeEvents(events: ExecEvent[]): TimelineEntry[] {
  return events.map((e) => ({ type: e.type, data: e.data, ts: e.ts }));
}

const IGNORED_TYPES = new Set(["response.token", "response.started", "pong", "usage.updated"]);

function s(data: Record<string, unknown>, key: string): string | null {
  const v = data[key];
  return typeof v === "string" ? v : null;
}
function n(data: Record<string, unknown>, key: string): number | null {
  const v = data[key];
  return typeof v === "number" ? v : null;
}

function PlanSection({ steps, doneStepIds }: { steps: PlanStep[]; doneStepIds?: string[] }) {
  return (
    <ul className="space-y-2">
      {steps.map((step, i) => {
        const done = doneStepIds?.includes(step.id) ?? false;
        return (
          <li key={step.id ?? i} className="flex items-start gap-2 text-sm">
            {done ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
            ) : (
              <CircleDashed className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0">
              <p className="leading-snug">{step.description}</p>
              <p className="text-xs text-muted-foreground">
                {PLAN_STEP_TYPE_META[step.type]?.label ?? titleCase(step.type)}
                {step.query ? ` · “${step.query}”` : ""}
              </p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Rich, human-readable rendering of execution events. */
export function EventTimeline({
  entries,
  doneStepIds,
  className,
}: {
  entries: TimelineEntry[];
  doneStepIds?: string[];
  className?: string;
}) {
  const byType = (type: string) => entries.filter((e) => e.type === type);

  const classification = byType("query.classified").at(-1);
  const plans = byType("plan.created").at(-1);
  const retrievalStarts = byType("retrieval.started");
  const retrievalCompletes = byType("retrieval.completed");
  const toolStarts = byType("tool.started");
  const toolCompletes = byType("tool.completed");
  const crewStarts = byType("crew.started");
  const crewCompletes = byType("crew.completed");
  const evidence = byType("evidence.evaluated");
  const usage = byType("usage.updated").at(-1);
  const agentStatuses = byType("agent.status");
  const errors = byType("error");

  const usageData = usage?.data;
  const totalTokens =
    usageData && typeof usageData.total_tokens === "number" ? usageData.total_tokens : null;

  const toolCalls = toolStarts.map((start) => {
    const toolCallId = s(start.data, "tool_call_id");
    const complete = toolCompletes.find((c) => s(c.data, "tool_call_id") === toolCallId);
    return {
      tool: s(start.data, "tool") ?? "tool",
      args: (start.data.arguments ?? null) as Record<string, unknown> | null,
      ok: complete ? complete.data.ok === true : null,
      durationMs: complete ? n(complete.data, "duration_ms") : null,
      summary: complete ? s(complete.data, "summary") : null,
    };
  });

  const retrievals = retrievalStarts.map((start) => {
    const stageId = s(start.data, "stage_id");
    const complete = retrievalCompletes.find((c) => s(c.data, "stage_id") === stageId);
    return {
      query: s(start.data, "query") ?? "",
      mode: s(start.data, "mode") ?? "",
      kbIds: Array.isArray(start.data.kb_ids) ? (start.data.kb_ids as string[]) : [],
      sources: complete ? n(complete.data, "sources_count") : null,
      durationMs: complete ? n(complete.data, "duration_ms") : null,
      done: Boolean(complete),
    };
  });

  const stagesSeen = agentStatuses
    .map((e) => s(e.data, "stage"))
    .filter((v): v is string => Boolean(v));

  return (
    <div className={className}>
      {classification && (
        <CollapsibleSection
          icon={<Brain className="h-3.5 w-3.5" />}
          title="Classification"
          defaultOpen={false}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {s(classification.data, "intent") && (
              <Badge variant="indigo">Intent: {s(classification.data, "intent")}</Badge>
            )}
            {s(classification.data, "complexity") && (
              <Badge variant="violet">Complexity: {s(classification.data, "complexity")}</Badge>
            )}
            {classification.data.decomposed === true && <Badge variant="info">Decomposed</Badge>}
          </div>
          {s(classification.data, "reasoning") && (
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {s(classification.data, "reasoning")}
            </p>
          )}
        </CollapsibleSection>
      )}

      {plans && Array.isArray(plans.data.steps) && plans.data.steps.length > 0 && (
        <CollapsibleSection
          icon={<ListTree className="h-3.5 w-3.5" />}
          title={`Plan (${plans.data.steps.length} step${plans.data.steps.length === 1 ? "" : "s"})`}
          defaultOpen={false}
        >
          <PlanSection steps={plans.data.steps as PlanStep[]} doneStepIds={doneStepIds} />
        </CollapsibleSection>
      )}

      {retrievals.length > 0 && (
        <CollapsibleSection
          icon={<Database className="h-3.5 w-3.5" />}
          title={`Retrieval (${retrievals.reduce((acc, r) => acc + (r.sources ?? 0), 0)} sources)`}
          defaultOpen={false}
        >
          <ul className="space-y-2.5">
            {retrievals.map((r, i) => (
              <li key={i} className="text-sm">
                <div className="flex items-center gap-2">
                  {r.done ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  ) : (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" />
                  )}
                  <span className="truncate font-medium">{r.query || "(no query)"}</span>
                </div>
                <p className="ml-6 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                  <span className="capitalize">{r.mode}</span>
                  {r.kbIds.length > 0 && <span>{r.kbIds.length} KB</span>}
                  {r.sources !== null && <span>{r.sources} sources</span>}
                  {r.durationMs !== null && (
                    <span className="inline-flex items-center gap-0.5">
                      <Clock className="h-3 w-3" />
                      {formatDuration(r.durationMs)}
                    </span>
                  )}
                </p>
              </li>
            ))}
          </ul>
        </CollapsibleSection>
      )}

      {toolCalls.length > 0 && (
        <CollapsibleSection
          icon={<Wrench className="h-3.5 w-3.5" />}
          title={`Tool calls (${toolCalls.length})`}
          defaultOpen={false}
        >
          <ul className="space-y-2.5">
            {toolCalls.map((t, i) => (
              <li key={i} className="text-sm">
                <div className="flex items-center gap-2">
                  {t.ok === null ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" />
                  ) : t.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-destructive" />
                  )}
                  <span className="font-medium">{t.tool}</span>
                  {t.durationMs !== null && (
                    <span className="text-xs text-muted-foreground">{formatDuration(t.durationMs)}</span>
                  )}
                </div>
                {t.summary && <p className="ml-6 mt-0.5 text-xs text-muted-foreground">{t.summary}</p>}
                {t.args && Object.keys(t.args).length > 0 && (
                  <pre className="ml-6 mt-1 max-h-24 overflow-auto rounded bg-muted/40 p-2 font-mono text-[11px] text-muted-foreground">
                    {JSON.stringify(t.args, null, 2)}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        </CollapsibleSection>
      )}

      {crewStarts.length > 0 && (
        <CollapsibleSection
          icon={<Users className="h-3.5 w-3.5" />}
          title="Deep research crew"
          defaultOpen={false}
        >
          {crewStarts.map((e, i) => (
            <p key={i} className="text-sm">
              Crew <span className="font-medium">{s(e.data, "crew") ?? "research"}</span>
              {Array.isArray(e.data.agents) && ` · ${e.data.agents.length} agents`}
            </p>
          ))}
          {crewCompletes.map((e, i) => (
            <p key={i} className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
              {s(e.data, "summary") ?? "Completed"}
              {n(e.data, "duration_ms") !== null && ` · ${formatDuration(n(e.data, "duration_ms"))}`}
            </p>
          ))}
        </CollapsibleSection>
      )}

      {evidence.length > 0 && (
        <CollapsibleSection
          icon={<FlaskConical className="h-3.5 w-3.5" />}
          title={`Evidence evaluation (${evidence.length})`}
          defaultOpen={false}
        >
          <ul className="space-y-2.5">
            {evidence.map((e, i) => (
              <li key={i} className="text-sm">
                <div className="flex items-center gap-2">
                  {e.data.sufficient === true ? (
                    <Badge variant="success">Sufficient</Badge>
                  ) : e.data.sufficient === false ? (
                    <Badge variant="warning">Insufficient</Badge>
                  ) : (
                    <Badge variant="muted">Evaluated</Badge>
                  )}
                  {n(e.data, "iteration") !== null && (
                    <span className="text-xs text-muted-foreground">
                      Iteration {n(e.data, "iteration")}
                    </span>
                  )}
                </div>
                {s(e.data, "reasoning") && (
                  <p className="mt-0.5 text-xs text-muted-foreground">{s(e.data, "reasoning")}</p>
                )}
                {Array.isArray(e.data.gaps) && e.data.gaps.length > 0 && (
                  <p className="mt-0.5 text-xs text-amber-600 dark:text-amber-400">
                    Gaps: {(e.data.gaps as string[]).join("; ")}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </CollapsibleSection>
      )}

      {stagesSeen.length > 0 && (
        <CollapsibleSection
          icon={<ChevronRight className="h-3.5 w-3.5" />}
          title="Pipeline stages"
          defaultOpen={false}
        >
          <div className="flex flex-wrap gap-1.5">
            {stagesSeen.map((stage, i) => (
              <Badge key={`${stage}-${i}`} variant="muted" className="capitalize">
                {stage}
              </Badge>
            ))}
          </div>
        </CollapsibleSection>
      )}

      {(totalTokens !== null || errors.length > 0) && (
        <CollapsibleSection
          icon={errors.length > 0 ? <ShieldCheck className="h-3.5 w-3.5" /> : <Coins className="h-3.5 w-3.5" />}
          title="Usage & errors"
          defaultOpen={errors.length > 0}
        >
          {usageData && typeof usageData.prompt_tokens === "number" && (
            <p className="text-sm tabular-nums text-muted-foreground">
              Prompt {usageData.prompt_tokens.toLocaleString()} · Completion{" "}
              {String(usageData.completion_tokens ?? "—")} · Total{" "}
              <span className="font-medium text-foreground">
                {totalTokens !== null ? totalTokens.toLocaleString() : "—"}
              </span>
            </p>
          )}
          {errors.map((e, i) => (
            <p key={i} className="mt-1.5 text-sm text-destructive">
              {s(e.data, "message") ?? "Operational error"}
            </p>
          ))}
        </CollapsibleSection>
      )}

      {entries.filter((e) => !IGNORED_TYPES.has(e.type)).length === 0 && (
        <p className="py-2 text-sm text-muted-foreground">No agent events recorded.</p>
      )}
    </div>
  );
}
