"use client";

import { useState } from "react";
import { CircleHelp, Send } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useClarifyExecution } from "@/hooks/use-executions";

type ClarificationCardProps = {
  executionId: string;
  question: string;
  reason?: string | null;
  encounter?: number | null;
  max?: number | null;
  /** False only when the backend explicitly disallows skipping. */
  canStopAsking: boolean;
};

/**
 * Inline card shown while an execution parks in waiting_input — the agent
 * asked a clarifying question and the user must answer (or continue without
 * further clarifications when allowed).
 */
export function ClarificationCard({
  executionId,
  question,
  reason,
  encounter,
  max,
  canStopAsking,
}: ClarificationCardProps) {
  const [answer, setAnswer] = useState("");
  const clarifyMutation = useClarifyExecution();
  const pending = clarifyMutation.isPending;
  const canSubmit = answer.trim().length > 0 && !pending;

  async function submitAnswer() {
    const trimmed = answer.trim();
    if (!trimmed || pending) return;
    try {
      await clarifyMutation.mutateAsync({ executionId, body: { answer: trimmed } });
      setAnswer("");
    } catch {
      // Error toast is handled by the hook.
    }
  }

  async function stopAsking() {
    if (pending) return;
    try {
      await clarifyMutation.mutateAsync({ executionId, body: { answer: "", stop_asking: true } });
      setAnswer("");
    } catch {
      // Error toast is handled by the hook.
    }
  }

  const progress =
    encounter !== null && encounter !== undefined
      ? max === null || max === undefined
        ? `Question ${encounter} · no limit`
        : `Question ${encounter} of ${max}`
      : null;

  return (
    <div className="rounded-xl border border-indigo-500/40 bg-indigo-500/5 p-4 shadow-sm">
      <div className="mb-2 flex items-center gap-2">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/15">
          <CircleHelp className="h-4 w-4 text-indigo-500 dark:text-indigo-400" />
        </span>
        <p className="text-sm font-semibold">Clarification needed</p>
        {progress && <Badge variant="indigo" className="shrink-0">{progress}</Badge>}
      </div>
      <p className="text-sm leading-relaxed">{question || "Could you add a bit more detail?"}</p>
      {reason && (
        <p className="mt-1 text-xs text-muted-foreground">Why it asks: {reason}</p>
      )}
      <div className="mt-3 flex items-center gap-2">
        <Input
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && canSubmit) {
              e.preventDefault();
              void submitAnswer();
            }
          }}
          placeholder="Type your answer…"
          disabled={pending}
          className="h-9 flex-1"
          aria-label="Clarification answer"
        />
        <Button
          variant="gradient"
          size="sm"
          className="h-9 gap-1.5"
          disabled={!canSubmit}
          onClick={() => void submitAnswer()}
        >
          <Send className="h-3.5 w-3.5" />
          Answer
        </Button>
      </div>
      {canStopAsking && (
        <div className="mt-2">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-muted-foreground"
            disabled={pending}
            onClick={() => void stopAsking()}
          >
            Continue without clarifications
          </Button>
        </div>
      )}
    </div>
  );
}
