"use client";

import { useMemo, useState } from "react";
import {
  Activity,
  Brain,
  CheckCircle2,
  CircleDashed,
  CircleHelp,
  Clock,
  Coins,
  Database,
  FileText,
  FlaskConical,
  Globe,
  ListTree,
  Loader2,
  MessageSquareText,
  ShieldCheck,
  Sparkles,
  Users,
  Wrench,
  XCircle,
  Zap,
  type LucideIcon,
  Gauge,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CollapsibleSection } from "@/components/collapsible-section";
import { ErrorState } from "@/components/error-state";
import { ExecutionStatusBadge } from "@/components/status-badge";
import { useExecutionTrace } from "@/hooks/use-executions";
import { PLAN_STEP_TYPE_META, withV2Defaults } from "@/lib/constants";
import type { PlanStep, TraceStage } from "@/types/api";
import {
  cn,
  formatDateTime,
  formatDuration,
  formatPercent,
  shortId,
  titleCase,
  truncate,
} from "@/lib/utils";

// ── Helpers ─────────────────────────────────────────────────────────────────

const PLAN_STEP_ICONS: Record<PlanStep["type"], LucideIcon> = {
  rag_retrieval: Database,
  web_search: Globe,
  web_fetch: FileText,
  tool: Wrench,
  analysis: FlaskConical,
};

const TRACE_STAGE_META: Record<TraceStage["type"], { icon: LucideIcon; label: string }> = {
  cache: { icon: Zap, label: "Cache check" },
  retrieval: { icon: Database, label: "Retrieval" },
  tool: { icon: Wrench, label: "Tool call" },
  crew: { icon: Users, label: "Deep research crew" },
  evidence_evaluation: { icon: FlaskConical, label: "Evidence evaluation" },
  clarification: { icon: CircleHelp, label: "Clarification" },
};

function stageDurationMs(stage: TraceStage): number | null {
  if (stage.type === "retrieval" || stage.type === "tool") {
    return stage.duration_ms ?? null;
  }
  return null;
}

function Chip({ children, title }: { children: React.ReactNode; title?: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
      {children}
    </span>
  );
}

function KeyValueGrid({ rows }: { rows: { label: string; value: React.ReactNode }[] }) {
  return (
    <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
      {rows.map((row) => (
        <div key={row.label} className="flex items-baseline justify-between gap-3 text-xs">
          <span className="shrink-0 text-muted-foreground">{row.label}</span>
          <span className="min-w-0 truncate text-right font-medium text-foreground">{row.value}</span>
        </div>
      ))}
    </div>
  );
}

// ── Stage renderers ─────────────────────────────────────────────────────────

function RetrievalStageBody({ stage }: { stage: Extract<TraceStage, { type: "retrieval" }> }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <p className="break-words text-sm font-medium">{stage.query || "(no query)"}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="muted" className="capitalize">{stage.mode}</Badge>
        {stage.query_expansion && <Badge variant="info">Expansion</Badge>}
        {stage.rag_fusion && <Badge variant="violet">Fusion</Badge>}
        {stage.reranked === true && <Badge variant="success">Reranked</Badge>}
        {stage.sources_count != null && <Chip>{stage.sources_count} sources</Chip>}
        {stage.pinned_document_ids.length > 0 && (
          <Chip>{stage.pinned_document_ids.length} pinned docs</Chip>
        )}
        {stage.kb_ids.map((kbId) => (
          <Chip key={kbId} title={kbId}>KB {shortId(kbId)}</Chip>
        ))}
      </div>
      {stage.queries_used && stage.queries_used.length > 0 && (
        <div className="space-y-1 rounded-lg bg-muted/40 p-2">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            Queries produced by fusion ({stage.queries_used.length})
          </p>
          <ul className="space-y-0.5">
            {stage.queries_used.map((q, i) => (
              <li key={i} className="break-words text-xs text-muted-foreground">
                <span className="mr-1.5 font-mono text-[10px] text-indigo-500">{i + 1}.</span>
                {q}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ToolStageBody({ stage }: { stage: Extract<TraceStage, { type: "tool" }> }) {
  const args = stage.arguments ?? {};
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="muted" className="font-mono text-[11px]">{stage.tool}</Badge>
        {stage.ok === true && <Badge variant="success">OK</Badge>}
        {stage.ok === false && <Badge variant="danger">Failed</Badge>}
      </div>
      {stage.summary && <p className="text-xs text-muted-foreground">{stage.summary}</p>}
      {Object.keys(args).length > 0 && (
        <pre className="max-h-32 overflow-auto rounded-lg bg-muted/40 p-2 font-mono text-[11px] text-muted-foreground">
          {JSON.stringify(args, null, 2)}
        </pre>
      )}
    </div>
  );
}

function CrewStageBody({ stage }: { stage: Extract<TraceStage, { type: "crew" }> }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex flex-wrap gap-1.5">
        {stage.agents.map((agent) => (
          <Badge key={agent} variant="indigo" className="text-[11px]">{agent}</Badge>
        ))}
      </div>
      {stage.events.length > 0 && (
        <ul className="space-y-1">
          {stage.events.map((event, i) => {
            const message =
              (typeof event.data.message === "string" && event.data.message) ||
              (typeof event.data.summary === "string" && event.data.summary) ||
              (typeof event.data.agent === "string" && event.data.agent) ||
              null;
            return (
              <li key={i} className="flex items-start gap-2 text-xs text-muted-foreground">
                <span className="mt-1 inline-block h-1 w-1 shrink-0 rounded-full bg-muted-foreground" />
                <span className="min-w-0">
                  {message ?? truncate(JSON.stringify(event.data) || "", 160)}
                  <span className="ml-1.5 font-mono text-[10px] opacity-70">{event.type}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function EvidenceEvaluationStageBody({
  stage,
}: {
  stage: Extract<TraceStage, { type: "evidence_evaluation" }>;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        {stage.sufficient ? <Badge variant="success">Sufficient</Badge> : <Badge variant="warning">Insufficient</Badge>}
        <Chip>Iteration {stage.iteration}</Chip>
      </div>
      {stage.reasoning && <p className="text-xs text-muted-foreground">{stage.reasoning}</p>}
      {stage.gaps.length > 0 && (
        <p className="text-xs text-amber-600 dark:text-amber-400">Gaps: {stage.gaps.join("; ")}</p>
      )}
    </div>
  );
}

function ClarificationStageBody({
  stage,
}: {
  stage: Extract<TraceStage, { type: "clarification" }>;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant={stage.direction === "answered" ? "success" : stage.direction === "skipped" ? "muted" : "info"}>
          {titleCase(stage.direction)}
        </Badge>
        {stage.encounter != null && <Chip>#{stage.encounter}</Chip>}
      </div>
      {stage.question && <p className="text-sm">{stage.question}</p>}
      {stage.answer && (
        <p className="text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Answer:</span> {stage.answer}
        </p>
      )}
      {stage.reason && <p className="text-xs text-muted-foreground">{stage.reason}</p>}
    </div>
  );
}

function CacheStageBody({ stage }: { stage: Extract<TraceStage, { type: "cache" }> }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {stage.hit ? <Badge variant="success">Hit</Badge> : <Badge variant="muted">Miss</Badge>}
      {stage.similarity != null && (
        <Chip>
          similarity {formatPercent(stage.similarity, 0)}
          {stage.threshold != null ? ` / threshold ${formatPercent(stage.threshold, 0)}` : ""}
        </Chip>
      )}
    </div>
  );
}

function StageBody({ stage }: { stage: TraceStage }) {
  switch (stage.type) {
    case "retrieval":
      return <RetrievalStageBody stage={stage} />;
    case "tool":
      return <ToolStageBody stage={stage} />;
    case "crew":
      return <CrewStageBody stage={stage} />;
    case "evidence_evaluation":
      return <EvidenceEvaluationStageBody stage={stage} />;
    case "clarification":
      return <ClarificationStageBody stage={stage} />;
    case "cache":
      return <CacheStageBody stage={stage} />;
  }
}

// ── Evidence table ──────────────────────────────────────────────────────────

function EvidenceExcerpt({ excerpt }: { excerpt: string }) {
  const [expanded, setExpanded] = useState(false);
  const isLong = excerpt.length > 160;
  return (
    <div className="max-w-[420px]">
      <p className="whitespace-pre-wrap text-xs leading-snug text-muted-foreground">
        {expanded || !isLong ? excerpt : truncate(excerpt, 160)}
      </p>
      {isLong && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-0.5 text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
        >
          {expanded ? "Show less" : "Expand"}
        </button>
      )}
    </div>
  );
}

// ── Modal ───────────────────────────────────────────────────────────────────

type TraceModalProps = {
  executionId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function TraceModal({ executionId, open, onOpenChange }: TraceModalProps) {
  const traceQuery = useExecutionTrace(executionId, open);
  const trace = traceQuery.data;

  const durationMs =
    trace?.execution.started_at && trace.execution.completed_at
      ? new Date(trace.execution.completed_at).getTime() - new Date(trace.execution.started_at).getTime()
      : null;
  const running =
    trace?.execution.status === "running" ||
    trace?.execution.status === "queued" ||
    trace?.execution.status === "waiting_input";

  const configurationRows = useMemo(() => {
    if (!trace) return [];
    const config = withV2Defaults(trace.configuration);
    return [
      { label: "Retrieval mode", value: titleCase(config.retrieval.mode) },
      {
        label: "Top K",
        value: `${config.retrieval.top_k} → ${config.retrieval.final_top_k}`,
      },
      { label: "Similarity threshold", value: config.retrieval.similarity_threshold.toFixed(2) },
      { label: "Hybrid alpha", value: config.retrieval.hybrid_alpha.toFixed(2) },
      { label: "Reranking", value: config.retrieval.reranking_enabled ? "On" : "Off" },
      { label: "Query expansion", value: config.retrieval.query_expansion ? "On" : "Off" },
      { label: "RAG fusion", value: config.retrieval.rag_fusion ? "On" : "Off" },
      {
        label: "Pinned documents",
        value: config.retrieval.document_ids.length > 0 ? `${config.retrieval.document_ids.length}` : "None",
      },
      {
        label: "Semantic cache",
        value: config.cache.semantic_enabled
          ? `On · ≥ ${config.cache.similarity_threshold.toFixed(2)}`
          : "Off",
      },
      {
        label: "Clarifications",
        value: config.human_in_the_loop.enabled
          ? `On · max ${config.human_in_the_loop.max_clarifications ?? "unlimited"}`
          : "Off",
      },
      { label: "Dynamic routing", value: config.agents.dynamic_routing ? "On" : "Off" },
      { label: "Deep research crew", value: config.agents.allow_crew_research ? "Allowed" : "Off" },
      { label: "Temperature", value: config.generation.temperature.toFixed(1) },
      { label: "Response style", value: titleCase(config.generation.response_style) },
      { label: "Citations required", value: config.generation.citation_required ? "Yes" : "No" },
    ];
  }, [trace]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Centered modal (Esc / backdrop click / × all close) with an internal scroll region. */}
      <DialogContent className="flex max-h-[88vh] w-full max-w-5xl flex-col gap-0 overflow-hidden p-0">
        {/* Header */}
        <div className="flex shrink-0 items-center gap-3 border-b border-border px-5 py-3 pr-14">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <Activity className="h-4 w-4 shrink-0 text-indigo-500" />
            <div className="min-w-0">
              <DialogTitle className="truncate text-sm font-semibold">Execution trace</DialogTitle>
              <DialogDescription className="truncate font-mono text-[11px]">
                {executionId ? shortId(executionId) : "—"}
              </DialogDescription>
            </div>
          </div>
          {trace && (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
              {running && <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />}
              <ExecutionStatusBadge status={trace.execution.status} />
              <Badge variant="muted" className="tabular-nums">
                <Clock className="h-3 w-3" />
                {durationMs !== null ? formatDuration(durationMs) : running ? "In progress" : "—"}
              </Badge>
              {trace.usage && trace.usage.total_tokens > 0 && (
                <Badge variant="indigo" className="tabular-nums">
                  <Coins className="h-3 w-3" />
                  {trace.usage.total_tokens.toLocaleString()} tokens
                </Badge>
              )}
            </div>
          )}
        </div>

        {/* Body — plain bounded scroll region (Radix ScrollArea can't shrink reliably here). */}
        <div className="min-h-0 w-full flex-1 overflow-x-hidden overflow-y-auto">
          <div className="mx-auto min-w-0 max-w-4xl space-y-4 px-5 py-4">
            {traceQuery.isPending ? (
              <div className="space-y-3 py-2">
                <Skeleton className="h-8 w-56" />
                <Skeleton className="h-24 w-full rounded-lg" />
                <Skeleton className="h-24 w-full rounded-lg" />
                <Skeleton className="h-40 w-full rounded-lg" />
              </div>
            ) : traceQuery.isError || !trace ? (
              <ErrorState
                error={traceQuery.error}
                title="Could not load the execution trace"
                onRetry={() => void traceQuery.refetch()}
                className="py-8"
              />
            ) : (
              <>
                {trace.execution.error_message && (
                  <div className="rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive">
                    {trace.execution.error_message}
                  </div>
                )}

                {/* Workflow decision */}
                <CollapsibleSection
                  icon={<Brain className="h-3.5 w-3.5" />}
                  title="Workflow decision"
                  defaultOpen
                >
                  {trace.classification ? (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {trace.classification.intent && (
                          <Badge variant="indigo">Intent: {trace.classification.intent}</Badge>
                        )}
                        {trace.classification.complexity && (
                          <Badge variant="violet">Complexity: {trace.classification.complexity}</Badge>
                        )}
                        {trace.classification.decomposed && <Badge variant="info">Decomposed</Badge>}
                      </div>
                      {trace.classification.reasoning && (
                        <p className="text-sm leading-relaxed text-muted-foreground">
                          {trace.classification.reasoning}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">No classification was recorded.</p>
                  )}
                  {trace.plan && trace.plan.length > 0 && (
                    <>
                      <Separator className="my-3" />
                      <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        Plan ({trace.plan.length} step{trace.plan.length === 1 ? "" : "s"})
                      </p>
                      <ul className="space-y-2">
                        {trace.plan.map((step) => {
                          const StepIcon = PLAN_STEP_ICONS[step.type] ?? ListTree;
                          return (
                            <li key={step.id} className="flex items-start gap-2 text-sm">
                              <StepIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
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
                    </>
                  )}
                </CollapsibleSection>

                {/* Pipeline stages */}
                <CollapsibleSection
                  icon={<ListTree className="h-3.5 w-3.5" />}
                  title={`Pipeline stages (${trace.stages.length})`}
                  defaultOpen
                >
                  {trace.stages.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No stages recorded yet.</p>
                  ) : (
                    <ol className="relative space-y-4 pl-1">
                      {trace.stages.map((stage, i) => {
                        const meta = TRACE_STAGE_META[stage.type];
                        const StageIcon = meta?.icon ?? Sparkles;
                        const duration = stageDurationMs(stage);
                        const isLast = i === trace.stages.length - 1;
                        return (
                          <li key={`${stage.type}-${i}`} className="relative flex gap-3">
                            {/* Timeline rail */}
                            <div className="flex flex-col items-center">
                              <span
                                className={cn(
                                  "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset",
                                  stage.type === "cache" && stage.hit
                                    ? "bg-emerald-500/10 text-emerald-500 ring-emerald-500/25"
                                    : "bg-indigo-500/10 text-indigo-500 ring-indigo-500/25",
                                )}
                              >
                                <StageIcon className="h-3.5 w-3.5" />
                              </span>
                              {!isLast && <span className="mt-1 w-px flex-1 bg-border" />}
                            </div>
                            <div className="min-w-0 flex-1 pb-1">
                              <div className="mb-1 flex items-center gap-2">
                                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                  {meta?.label ?? titleCase(stage.type)}
                                </p>
                                {duration !== null && (
                                  <Badge variant="muted" className="tabular-nums">
                                    <Clock className="h-3 w-3" />
                                    {formatDuration(duration)}
                                  </Badge>
                                )}
                              </div>
                              <StageBody stage={stage} />
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </CollapsibleSection>

                {/* Evidence */}
                {trace.evidence.length > 0 && (
                  <CollapsibleSection
                    icon={<FileText className="h-3.5 w-3.5" />}
                    title={`Evidence (${trace.evidence.length} chunks)`}
                    defaultOpen
                  >
                    <div className="rounded-lg border border-border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Document</TableHead>
                            <TableHead className="w-14">Page</TableHead>
                            <TableHead className="w-20">Score</TableHead>
                            <TableHead className="hidden w-24 sm:table-cell">Rerank</TableHead>
                            <TableHead>Excerpt</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {trace.evidence.map((e, i) => (
                            <TableRow key={i}>
                              <TableCell className="max-w-[180px]">
                                <p className="flex items-center gap-1.5 truncate text-xs font-medium">
                                  <FileText className="h-3 w-3 shrink-0 text-muted-foreground" />
                                  {e.document_filename}
                                </p>
                              </TableCell>
                              <TableCell className="text-xs tabular-nums text-muted-foreground">
                                {e.page_number ?? "—"}
                              </TableCell>
                              <TableCell className="text-xs tabular-nums">
                                {formatPercent(e.retrieval_score, 0)}
                              </TableCell>
                              <TableCell className="hidden text-xs tabular-nums sm:table-cell">
                                {e.rerank_score != null ? formatPercent(e.rerank_score, 0) : "—"}
                              </TableCell>
                              <TableCell>
                                <EvidenceExcerpt excerpt={e.excerpt} />
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </CollapsibleSection>
                )}

                {/* Response confidence */}
                {trace.validation?.confidence != null && (
                  <CollapsibleSection
                    icon={<Gauge className="h-3.5 w-3.5" />}
                    title="Response confidence"
                    defaultOpen
                  >
                    <div className="flex items-center justify-between gap-2 px-1">
                      <span className="text-sm text-muted-foreground">
                        Deterministic score from citation coverage, evidence sufficiency and evidence depth.
                      </span>
                      <Badge
                        variant={
                          trace.validation.confidence_level === "high"
                            ? "success"
                            : trace.validation.confidence_level === "medium"
                              ? "info"
                              : "muted"
                        }
                      >
                        {trace.validation.confidence_level} · {Math.round((trace.validation.confidence ?? 0) * 100)}%
                      </Badge>
                    </div>
                    {trace.validation.confidence_basis && (
                      <p className="mt-1 px-1 text-[11px] text-muted-foreground">
                        Coverage {Math.round((trace.validation.confidence_basis.citation_coverage ?? 0) * 100)}% ·{" "}
                        {trace.validation.confidence_basis.evidence_chunks} evidence chunk(s) · sufficiency:{" "}
                        {trace.validation.confidence_basis.evidence_sufficient ? "yes" : "partial"}
                      </p>
                    )}
                  </CollapsibleSection>
                )}

                {/* Validation */}
                {trace.validation && (
                  <CollapsibleSection
                    icon={<ShieldCheck className="h-3.5 w-3.5" />}
                    title="Validation"
                    defaultOpen
                  >
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {trace.validation.any_cited ? (
                          <Badge variant="success">
                            <CheckCircle2 className="h-3 w-3" />
                            Citations present
                          </Badge>
                        ) : (
                          <Badge variant="warning">
                            <CircleDashed className="h-3 w-3" />
                            No citations
                          </Badge>
                        )}
                        {trace.validation.all_valid ? (
                          <Badge variant="success">All citations valid</Badge>
                        ) : (
                          <Badge variant="danger">
                            <XCircle className="h-3 w-3" />
                            Invalid citations
                          </Badge>
                        )}
                        <Chip>{trace.validation.citations_resolved} resolved</Chip>
                      </div>
                      {trace.validation.invalid_citations.length > 0 && (
                        <p className="text-xs text-destructive">
                          Invalid citation indexes: {trace.validation.invalid_citations.join(", ")}
                        </p>
                      )}
                    </div>
                  </CollapsibleSection>
                )}

                {/* Token usage & timings */}
                <CollapsibleSection icon={<Coins className="h-3.5 w-3.5" />} title="Usage & timings">
                  <KeyValueGrid
                    rows={[
                      {
                        label: "Prompt tokens",
                        value: trace.usage ? trace.usage.prompt_tokens.toLocaleString() : "—",
                      },
                      {
                        label: "Completion tokens",
                        value: trace.usage ? trace.usage.completion_tokens.toLocaleString() : "—",
                      },
                      {
                        label: "Total tokens",
                        value: trace.usage ? trace.usage.total_tokens.toLocaleString() : "—",
                      },
                      {
                        label: "Retrieval time",
                        value: trace.timings.retrieval_ms != null ? formatDuration(trace.timings.retrieval_ms) : "—",
                      },
                      {
                        label: "Tools time",
                        value: trace.timings.tools_ms != null ? formatDuration(trace.timings.tools_ms) : "—",
                      },
                      { label: "Events", value: String(trace.timings.events_count) },
                    ]}
                  />
                </CollapsibleSection>

                {/* Clarification log */}
                {trace.clarifications.length > 0 && (
                  <CollapsibleSection
                    icon={<MessageSquareText className="h-3.5 w-3.5" />}
                    title={`Clarifications (${trace.clarifications.length})`}
                    defaultOpen={false}
                  >
                    <ul className="space-y-2.5">
                      {trace.clarifications.map((c, i) => (
                        <li key={i} className="space-y-0.5 text-sm">
                          <p className="flex items-start gap-2">
                            <CircleHelp className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-500" />
                            <span>{c.question}</span>
                          </p>
                          {c.answer && (
                            <p className="ml-6 text-xs text-muted-foreground">
                              <span className="font-medium text-foreground">Answer:</span> {c.answer}
                            </p>
                          )}
                          <p className="ml-6">
                            <Badge
                              variant={
                                c.status === "answered" ? "success" : c.status === "skipped" ? "muted" : "info"
                              }
                              className="text-[10px]"
                            >
                              {titleCase(c.status)}
                            </Badge>
                          </p>
                        </li>
                      ))}
                    </ul>
                  </CollapsibleSection>
                )}

                {/* Configuration snapshot */}
                <CollapsibleSection
                  icon={<Wrench className="h-3.5 w-3.5" />}
                  title="Configuration snapshot"
                  defaultOpen={false}
                >
                  <KeyValueGrid rows={configurationRows} />
                </CollapsibleSection>

                {/* Raw timeline */}
                {trace.timeline.length > 0 && (
                  <CollapsibleSection
                    icon={<Activity className="h-3.5 w-3.5" />}
                    title={`Raw timeline (${trace.timeline.length} events)`}
                    defaultOpen={false}
                  >
                    <div className="max-h-72 overflow-y-auto rounded-lg border border-border">
                      <table className="w-full text-left text-xs">
                        <tbody>
                          {trace.timeline.map((entry) => (
                            <tr key={entry.seq} className="border-b border-border last:border-b-0">
                              <td className="w-10 px-2 py-1.5 font-mono text-[10px] text-muted-foreground">
                                {entry.seq}
                              </td>
                              <td className="px-2 py-1.5">
                                <span className="font-mono text-[11px]">{entry.type}</span>
                              </td>
                              <td className="w-40 whitespace-nowrap px-2 py-1.5 text-[10px] text-muted-foreground">
                                {entry.ts ? formatDateTime(entry.ts) : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </CollapsibleSection>
                )}
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
