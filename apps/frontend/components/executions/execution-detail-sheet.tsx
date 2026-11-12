"use client";

import {
  Ban,
  Copy,
  Database,
  FileText,
  Hash,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { CollapsibleSection } from "@/components/collapsible-section";
import { EventTimeline, fromRestEvents } from "@/components/chat/event-timeline";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/error-state";
import { ExecutionStatusBadge } from "@/components/status-badge";
import {
  useCancelExecution,
  useExecution,
  useExecutionEvents,
  useExecutionSources,
} from "@/hooks/use-executions";
import type { Execution } from "@/types/api";
import { formatDateTime, formatDuration, formatPercent, shortId } from "@/lib/utils";

type ExecutionDetailSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  executionId: string | null;
};

function durationOf(execution: Execution): number | null {
  if (!execution.started_at) return null;
  const end = execution.completed_at ?? new Date().toISOString();
  return new Date(end).getTime() - new Date(execution.started_at).getTime();
}

function ConfigSnapshot({ execution }: { execution: Execution }) {
  const config = execution.configuration_snapshot;
  if (!config) return null;
  const rows: [string, string][] = [
    ["Mode", config.retrieval.mode],
    ["Top K", String(config.retrieval.top_k)],
    ["Final top K", String(config.retrieval.final_top_k)],
    ["Similarity threshold", config.retrieval.similarity_threshold.toFixed(2)],
    ["Hybrid alpha", config.retrieval.hybrid_alpha.toFixed(2)],
    ["Reranking", config.retrieval.reranking_enabled ? "on" : "off"],
    ["Knowledge bases", `${config.retrieval.knowledge_base_ids.length}`],
    ["Dynamic routing", config.agents.dynamic_routing ? "on" : "off"],
    ["Query decomposition", config.agents.query_decomposition ? "on" : "off"],
    ["Deep research", config.agents.allow_crew_research ? "on" : "off"],
    ["Max iterations", String(config.agents.max_iterations)],
    ["Temperature", config.generation.temperature.toFixed(1)],
    ["Max output tokens", String(config.generation.max_output_tokens)],
    ["Response style", config.generation.response_style],
    ["Citations required", config.generation.citation_required ? "yes" : "no"],
    [
      "Tools",
      Object.entries(config.tools)
        .filter(([, v]) => v)
        .map(([k]) => k.replace("_enabled", ""))
        .join(", ") || "none",
    ],
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-xs font-medium capitalize">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ExecutionDetailSheet({ open, onOpenChange, executionId }: ExecutionDetailSheetProps) {
  const executionQuery = useExecution(open ? executionId : null);
  const eventsQuery = useExecutionEvents(open ? executionId : null, true);
  const sourcesQuery = useExecutionSources(open ? executionId : null, true);
  const cancelMutation = useCancelExecution();

  const execution = executionQuery.data;
  const canCancel = execution?.status === "queued" || execution?.status === "running";

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 sm:max-w-lg">
        <SheetHeader className="px-5 pb-4 pt-6">
          <SheetTitle className="flex items-center gap-2 text-base">
            Execution
            {executionId && (
              <button
                type="button"
                className="font-mono text-xs text-muted-foreground hover:text-foreground"
                onClick={() => {
                  void navigator.clipboard.writeText(executionId).then(() => toast.success("ID copied"));
                }}
                title="Copy execution ID"
              >
                <Copy className="mr-1 inline h-3 w-3" />
                {shortId(executionId)}
              </button>
            )}
          </SheetTitle>
          <SheetDescription className="flex flex-wrap items-center gap-2 pt-1">
            {execution ? (
              <>
                <ExecutionStatusBadge status={execution.status} />
                <span>{formatDateTime(execution.created_at)}</span>
                {durationOf(execution) !== null && (
                  <span>{formatDuration(durationOf(execution))}</span>
                )}
                {execution.token_usage && (
                  <Badge variant="muted" className="tabular-nums">
                    {execution.token_usage.total_tokens.toLocaleString()} tokens
                  </Badge>
                )}
              </>
            ) : (
              <Skeleton className="h-4 w-48" />
            )}
          </SheetDescription>
        </SheetHeader>
        <Separator />

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {executionQuery.isError && (
            <ErrorState error={executionQuery.error} onRetry={() => void executionQuery.refetch()} />
          )}
          {!executionQuery.isPending && execution && (
            <>
              {execution.error_message && (
                <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
                  {execution.error_message}
                </div>
              )}
              <CollapsibleSection
                icon={<Database className="h-3.5 w-3.5" />}
                title="Configuration snapshot"
                defaultOpen={false}
              >
                <ConfigSnapshot execution={execution} />
              </CollapsibleSection>
            </>
          )}

          <CollapsibleSection
            icon={<FileText className="h-3.5 w-3.5" />}
            title="Event timeline"
            defaultOpen
          >
            {eventsQuery.isPending ? (
              <div className="space-y-2 py-1">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-4 w-1/2" />
              </div>
            ) : eventsQuery.isError ? (
              <p className="py-1 text-sm text-muted-foreground">Could not load events.</p>
            ) : (
              <EventTimeline entries={fromRestEvents(eventsQuery.data?.items ?? [])} />
            )}
          </CollapsibleSection>

          <CollapsibleSection
            icon={<Hash className="h-3.5 w-3.5" />}
            title={`Sources (${sourcesQuery.data?.length ?? 0})`}
            defaultOpen={false}
          >
            {sourcesQuery.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            ) : (sourcesQuery.data ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">No sources were retrieved.</p>
            ) : (
              <ul className="space-y-2">
                {(sourcesQuery.data ?? []).map((s, i) => (
                  <li key={`${s.chunk_id}-${i}`} className="rounded-lg border border-border p-2.5">
                    <div className="mb-1 flex flex-wrap items-center gap-1.5">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                      <span className="min-w-0 flex-1 truncate text-xs font-medium">
                        {s.document_filename}
                      </span>
                      {s.page_number != null && <Badge variant="muted">p.{s.page_number}</Badge>}
                      <Badge variant="indigo">{formatPercent(s.retrieval_score)}</Badge>
                    </div>
                    <p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">
                      {s.excerpt}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </CollapsibleSection>
        </div>

        {canCancel && executionId && (
          <div className="border-t border-border p-4">
            <Button
              variant="destructive"
              className="w-full"
              disabled={cancelMutation.isPending}
              onClick={() => cancelMutation.mutate(executionId)}
            >
              <Ban className="h-4 w-4" />
              Cancel execution
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
