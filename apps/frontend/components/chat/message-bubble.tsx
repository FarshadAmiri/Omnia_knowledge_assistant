"use client";

import { memo } from "react";
import {
  Brain,
  CircleDashed,
  Database,
  FlaskConical,
  ListTree,
  Loader2,
  PenLine,
  ScrollText,
  ShieldCheck,
  Sparkles,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { AgentStage, Citation, Message } from "@/types/api";
import type { ExecutionRuntime } from "@/stores/execution";
import { Markdown } from "@/components/markdown";
import { CitationChip, renderCitationText } from "@/components/chat/citation-text";
import { useExecutionSources } from "@/hooks/use-executions";
import { TraceModal } from "@/components/chat/trace-modal";
import { STAGE_META } from "@/lib/constants";
import { formatNumber } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";

export type OpenSourceHandler = (citation: Citation, all: Citation[]) => void;

/**
 * Rich citation chips under a completed answer: document name + page.
 * Data source: execution sources (GET /executions/{id}/sources), fetched
 * lazily when the persisted message carries no inline citations.
 */
function SourceCitationChips({
  executionId,
  inlineCitations,
  onOpenSource,
}: {
  executionId: string;
  inlineCitations: Citation[];
  onOpenSource: OpenSourceHandler;
}) {
  const sourcesQuery = useExecutionSources(executionId, inlineCitations.length === 0);
  const sources = sourcesQuery.data ?? [];
  const shown = inlineCitations.length > 0
    ? inlineCitations
    : sources.map((s, i) => ({
        index: i + 1,
        document_id: s.document_id,
        chunk_id: s.chunk_id,
        knowledge_base_id: "",
        document_filename: s.document_filename,
        page_number: s.page_number,
        excerpt: s.excerpt,
        score: s.retrieval_score,
      }));

  if (shown.length === 0) return null;

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] font-medium text-muted-foreground">Citations:</span>
      {shown.map((c) => (
        <button
          key={`${c.index}-${c.chunk_id || c.document_filename}`}
          type="button"
          onClick={() => onOpenSource(c, shown)}
          title={`${c.document_filename}${c.page_number ? ` — page ${c.page_number}` : ""}`}
          className="inline-flex h-6 max-w-[260px] items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-500/5 px-1.5 text-[11px] text-indigo-600 transition-colors hover:bg-indigo-500/15 dark:text-indigo-300"
        >
          <span className="font-semibold">[{c.index}]</span>
          <span className="truncate">{c.document_filename}</span>
          {c.page_number != null && (
            <span className="text-muted-foreground">· p.{c.page_number}</span>
          )}
        </button>
      ))}
    </div>
  );
}

const STAGE_ICONS: Partial<Record<AgentStage, LucideIcon>> = {
  understanding: Brain,
  planning: ListTree,
  retrieval: Database,
  tools: Wrench,
  evaluation: FlaskConical,
  generation: PenLine,
  validation: ShieldCheck,
  finalizing: Sparkles,
};

function StageLine({ runtime }: { runtime: ExecutionRuntime }) {
  const StageIcon = runtime.stage ? (STAGE_ICONS[runtime.stage] ?? Sparkles) : Loader2;
  const label = runtime.stage ? (STAGE_META[runtime.stage]?.label ?? runtime.stage) : "Working";
  return (
    <div className="mb-2 flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
      <StageIcon className="h-3.5 w-3.5" />
      <span className="font-medium text-foreground">{label}</span>
      {runtime.stageMessage && <span className="truncate">— {runtime.stageMessage}</span>}
      {runtime.usage && runtime.usage.total_tokens > 0 && (
        <Badge variant="muted" className="ml-auto shrink-0 tabular-nums">
          {formatNumber(runtime.usage.total_tokens)} tokens
        </Badge>
      )}
    </div>
  );
}

function UserMessage({ message }: { message: Message }) {
  return (
    <div className="flex justify-end gap-3">
      <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-gradient-to-br from-indigo-500 to-violet-500 px-4 py-2.5 text-sm leading-relaxed text-white shadow-sm">
        <p className="whitespace-pre-wrap break-words">{message.content}</p>
      </div>
      <div
        className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-500/15 text-[11px] font-semibold text-indigo-600 dark:text-indigo-300"
        aria-hidden="true"
      >
        You
      </div>
    </div>
  );
}

type AssistantMessageProps = {
  message: Message;
  /** Execution that produced this message — powers the "Execution trace" button. */
  executionId: string | null;
  onOpenSource: OpenSourceHandler;
};

const AssistantMessage = memo(function AssistantMessage({
  message,
  executionId,
  onOpenSource,
}: AssistantMessageProps) {
  const [traceOpen, setTraceOpen] = useState(false);
  const failed = message.status === "failed";

  return (
    <div className="flex gap-3">
      <div className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500/15 to-violet-500/15 ring-1 ring-inset ring-indigo-500/25">
        <Sparkles className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-400" />
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        {failed ? (
          <div className="rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            This response failed to generate.
            {message.content && <p className="mt-1 text-muted-foreground">{message.content}</p>}
          </div>
        ) : (
          <Markdown
            content={message.content}
            citationRenderer={(text) =>
              renderCitationText(text, message.citations, (c) => onOpenSource(c, message.citations))
            }
          />
        )}

        {executionId && (
          <SourceCitationChips
            executionId={executionId}
            inlineCitations={message.citations}
            onOpenSource={onOpenSource}
          />
        )}

        {message.token_usage && (
          <p className="text-xs tabular-nums text-muted-foreground">
            {formatNumber(message.token_usage.total_tokens)} tokens
          </p>
        )}

        {executionId && !failed && (
          <div className="flex flex-wrap items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1.5 text-xs text-muted-foreground"
              onClick={() => setTraceOpen(true)}
            >
              <ScrollText className="h-3.5 w-3.5" />
              Execution trace
            </Button>
          </div>
        )}
        {executionId && (
          <TraceModal executionId={executionId} open={traceOpen} onOpenChange={setTraceOpen} />
        )}
      </div>
    </div>
  );
});

type PendingAssistantMessageProps = {
  runtime: ExecutionRuntime;
  onOpenSource: OpenSourceHandler;
};

function PendingAssistantMessage({ runtime, onOpenSource }: PendingAssistantMessageProps) {
  const [traceOpen, setTraceOpen] = useState(false);
  const done = runtime.status === "completed" || runtime.status === "cancelled";
  return (
    <div className="flex gap-3">
      <div className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500/15 to-violet-500/15 ring-1 ring-inset ring-indigo-500/25">
        <Sparkles className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-400" />
      </div>
      <div className="min-w-0 flex-1">
        {!done && <StageLine runtime={runtime} />}
        {runtime.plan.length > 0 && !runtime.streaming && (
          <div className="mb-2 space-y-1">
            {runtime.plan.map((step) => (
              <div key={step.id} className="flex items-center gap-2 text-xs text-muted-foreground">
                {runtime.doneStepIds.includes(step.id) ? (
                  <ShieldCheck className="h-3 w-3 text-emerald-500" />
                ) : (
                  <CircleDashed className="h-3 w-3" />
                )}
                {step.description}
              </div>
            ))}
          </div>
        )}
        {runtime.streamed.length > 0 && (
          <Markdown
            content={runtime.streamed}
            citationRenderer={(text) =>
              renderCitationText(text, runtime.citations, (c) => onOpenSource(c, runtime.citations))
            }
          />
        )}
        {runtime.streamed.length === 0 && done && (
          <p className="text-sm text-muted-foreground">No content was generated.</p>
        )}
        {!done && runtime.streamed.length > 0 && (
          <span className="mt-1 inline-block h-4 w-2 animate-pulse rounded-sm bg-indigo-500" aria-hidden="true" />
        )}
        {runtime.events.length > 0 && (
          <>
            <Button
              variant="ghost"
              size="sm"
              className="mt-1 h-7 gap-1.5 text-xs text-muted-foreground"
              onClick={() => setTraceOpen(true)}
            >
              <ScrollText className="h-3.5 w-3.5" />
              Execution trace
            </Button>
            <TraceModal executionId={runtime.id} open={traceOpen} onOpenChange={setTraceOpen} />
          </>
        )}
      </div>
    </div>
  );
}

export { UserMessage, AssistantMessage, PendingAssistantMessage };
