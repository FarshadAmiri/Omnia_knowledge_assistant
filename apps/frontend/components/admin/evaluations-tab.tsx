"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Beaker,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  FlaskConical,
  Gauge,
  Info,
  Loader2,
  Play,
  Target,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ErrorState } from "@/components/error-state";
import { EmptyState } from "@/components/empty-state";
import { useEvaluationRun, useEvaluationRuns, useStartEvaluation } from "@/hooks/use-evaluations";
import { useKnowledgeBases } from "@/hooks/use-knowledge-bases";
import { RETRIEVAL_MODES } from "@/lib/constants";
import type { EvaluationPerQuestion, EvaluationRunSummary } from "@/types/api";
import { cn, formatDateTime, formatDuration, formatPercent, titleCase } from "@/lib/utils";

// ── "How this works" info popover ───────────────────────────────────────────

const METHODOLOGY_TEXT = [
  "Dataset: an LLM reads the selected knowledge base and auto-generates grounded questions at varying difficulty (simple fact lookup → multi-hop synthesis). Each question carries a ground-truth document and literal keywords.",
  "Retrieval metrics are deterministic and reproducible: Recall@K, MRR, nDCG@K and graded Precision are computed against the expected document + keywords — no LLM opinion involved.",
  "Speed: retrieval latency is measured per question and reported as mean / p50 / p95.",
  "Judge (optional): a separate LLM scores generated answers for faithfulness and relevance. This is opinionated — it is shown separately from the deterministic retrieval metrics.",
];

function InfoPopover() {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="How evaluations work"
        onClick={() => setOpen((v) => !v)}
        className={cn(open && "bg-accent text-accent-foreground")}
      >
        <Info className="h-4 w-4" />
      </Button>
      {open && (
        <>
          {/* Click-away catcher */}
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-9 z-50 w-80 rounded-xl border border-border bg-popover p-4 shadow-lg">
            <p className="mb-2 text-sm font-semibold">How this works</p>
            <ul className="space-y-2">
              {METHODOLOGY_TEXT.map((line, i) => (
                <li key={i} className="flex gap-2 text-xs leading-relaxed text-muted-foreground">
                  <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-indigo-500" />
                  {line}
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}

// ── New evaluation dialog ───────────────────────────────────────────────────

function NewEvaluationDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const kbQuery = useKnowledgeBases();
  const startMutation = useStartEvaluation();

  const [kbId, setKbId] = useState("");
  const [numQuestions, setNumQuestions] = useState(6);
  const [mode, setMode] = useState<"dense" | "sparse" | "hybrid">("hybrid");
  const [topK, setTopK] = useState(10);
  const [hybridAlpha, setHybridAlpha] = useState(0.5);
  const [reranking, setReranking] = useState(false);
  const [expansion, setExpansion] = useState(false);
  const [fusion, setFusion] = useState(false);
  const [includeGeneration, setIncludeGeneration] = useState(false);
  const [judgeEnabled, setJudgeEnabled] = useState(false);
  const [judgeBaseUrl, setJudgeBaseUrl] = useState("");
  const [judgeModel, setJudgeModel] = useState("");
  const [judgeApiKey, setJudgeApiKey] = useState("");
  const [runId, setRunId] = useState<string | null>(null);

  const runQuery = useEvaluationRun(runId, { poll: true });
  const run = runQuery.data;
  const lastStatusRef = useRef<string | null>(null);

  // Notify once per terminal transition, then refresh the history list.
  useEffect(() => {
    const status = run?.status;
    if (!status || status === lastStatusRef.current) return;
    lastStatusRef.current = status;
    if (status === "completed") {
      const recall = run?.results?.retrieval.recall_at_k;
      toast.success("Evaluation completed", {
        description: recall != null ? `Recall@K ${formatPercent(recall, 0)}` : undefined,
      });
      onOpenChange(false);
    } else if (status === "failed") {
      toast.error("Evaluation failed", {
        description: run?.error_message ?? "Check the run in the history list.",
      });
    }
  }, [run?.status, run?.results, run?.error_message, onOpenChange]);

  function reset() {
    setNumQuestions(6);
    setMode("hybrid");
    setTopK(10);
    setHybridAlpha(0.5);
    setReranking(false);
    setExpansion(false);
    setFusion(false);
    setIncludeGeneration(false);
    setJudgeEnabled(false);
    setJudgeBaseUrl("");
    setJudgeModel("");
    setJudgeApiKey("");
    setRunId(null);
    lastStatusRef.current = null;
  }

  async function handleStart() {
    try {
      const result = await startMutation.mutateAsync({
        kb_id: kbId,
        num_questions: numQuestions,
        settings: {
          mode,
          knowledge_base_ids: [kbId],
          document_ids: [],
          top_k: topK,
          similarity_threshold: 0.0,
          hybrid_alpha: mode === "hybrid" ? hybridAlpha : 0.5,
          reranking_enabled: reranking,
          final_top_k: Math.min(topK, 8),
          query_expansion: fusion ? true : expansion,
          rag_fusion: fusion,
        },
        include_generation: includeGeneration,
        judge: judgeEnabled && judgeBaseUrl.trim() && judgeModel.trim()
          ? {
              base_url: judgeBaseUrl.trim(),
              model: judgeModel.trim(),
              api_key: judgeApiKey.trim() || undefined,
            }
          : undefined,
      });
      setRunId(result.run_id);
    } catch {
      // Toast handled by the hook.
    }
  }

  // Only offer collections the caller can manage (org admins are scoped to
  // their tenants' collections by the backend — Addendum 3).
  const kbs = useMemo(
    () => (kbQuery.data ?? []).filter((kb) => kb.my_permissions.includes("manage")),
    [kbQuery.data],
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Beaker className="h-4 w-4 text-indigo-500" />
            New evaluation
          </DialogTitle>
          <DialogDescription>
            Auto-generates grounded questions for a knowledge base and scores retrieval deterministically.
          </DialogDescription>
        </DialogHeader>

        {runId ? (
          /* ── Run in progress ── */
          <div className="space-y-4 py-2">
            <div className="flex items-center gap-3 rounded-lg border border-border p-4">
              {run?.status === "completed" ? (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-500" />
              ) : run?.status === "failed" ? (
                <XCircle className="h-5 w-5 shrink-0 text-destructive" />
              ) : (
                <Loader2 className="h-5 w-5 shrink-0 animate-spin text-indigo-500" />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {run?.status === "completed"
                    ? "Evaluation completed"
                    : run?.status === "failed"
                      ? "Evaluation failed"
                      : "Generating questions and retrieving…"}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {run ? `${run.dataset_name} · run ${runId.slice(0, 8)}` : `Run ${runId.slice(0, 8)}`}
                </p>
              </div>
              <Badge variant={run?.status === "completed" ? "success" : run?.status === "failed" ? "danger" : "info"}>
                {titleCase(run?.status ?? "running")}
              </Badge>
            </div>
            {run?.status === "failed" && run.error_message && (
              <p className="text-sm text-destructive">{run.error_message}</p>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                {run?.status === "running" ? "Keep in background" : "Close"}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          /* ── Form ── */
          <>
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label>Knowledge base</Label>
                {kbQuery.isPending ? (
                  <Skeleton className="h-9 w-full" />
                ) : kbs.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                    No knowledge bases you can manage.
                  </p>
                ) : (
                  <Select value={kbId} onValueChange={setKbId}>
                    <SelectTrigger>
                      <SelectValue placeholder="Pick a knowledge base" />
                    </SelectTrigger>
                    <SelectContent>
                      {kbs.map((kb) => (
                        <SelectItem key={kb.id} value={kb.id}>
                          <span>
                            {kb.name}
                            <span className="ml-1.5 text-xs text-muted-foreground">{kb.document_count} docs</span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="text-xs">Questions to generate</Label>
                  <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs tabular-nums">
                    {numQuestions}
                  </span>
                </div>
                <Slider
                  value={[numQuestions]}
                  min={2}
                  max={12}
                  step={1}
                  onValueChange={([v]) => setNumQuestions(v)}
                />
              </div>

              <Separator />

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs">Retrieval mode</Label>
                  <Select value={mode} onValueChange={(v) => setMode(v as typeof mode)}>
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {RETRIEVAL_MODES.map((m) => (
                        <SelectItem key={m.value} value={m.value}>
                          {m.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs">Top K</Label>
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">{topK}</span>
                  </div>
                  <Slider value={[topK]} min={1} max={50} step={1} onValueChange={([v]) => setTopK(v)} />
                </div>
              </div>
              {mode === "hybrid" && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs">Hybrid alpha (dense weight)</Label>
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                      {hybridAlpha.toFixed(2)}
                    </span>
                  </div>
                  <Slider
                    value={[hybridAlpha]}
                    min={0}
                    max={1}
                    step={0.05}
                    onValueChange={([v]) => setHybridAlpha(v)}
                  />
                </div>
              )}
              <div className="space-y-3">
                <SwitchRow
                  label="Reranking"
                  checked={reranking}
                  onCheckedChange={setReranking}
                />
                <SwitchRow
                  label="Query expansion"
                  checked={expansion}
                  onCheckedChange={setExpansion}
                  disabled={fusion}
                />
                <SwitchRow
                  label="RAG fusion"
                  description="Implies query expansion"
                  checked={fusion}
                  onCheckedChange={(v) => {
                    setFusion(v);
                    if (v) setExpansion(true);
                  }}
                />
                <SwitchRow
                  label="Include generation"
                  description="Also generate answers and measure answer latency (adds cost and time)"
                  checked={includeGeneration}
                  onCheckedChange={setIncludeGeneration}
                />
              </div>

              <Separator />

              <div className="space-y-3">
                <SwitchRow
                  label="Judge answers with an LLM"
                  description="Optional — opinionated faithfulness/relevance scoring, shown separately"
                  checked={judgeEnabled}
                  onCheckedChange={setJudgeEnabled}
                />
                {judgeEnabled && (
                  <div className="space-y-3 rounded-lg border border-border p-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="judge-base-url" className="text-xs">Base URL</Label>
                      <Input
                        id="judge-base-url"
                        value={judgeBaseUrl}
                        onChange={(e) => setJudgeBaseUrl(e.target.value)}
                        placeholder="https://api.openai.com/v1"
                        className="h-8 text-xs"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="judge-model" className="text-xs">Model</Label>
                      <Input
                        id="judge-model"
                        value={judgeModel}
                        onChange={(e) => setJudgeModel(e.target.value)}
                        placeholder="gpt-4o-mini"
                        className="h-8 text-xs"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="judge-api-key" className="text-xs">API key (optional)</Label>
                      <Input
                        id="judge-api-key"
                        type="password"
                        value={judgeApiKey}
                        onChange={(e) => setJudgeApiKey(e.target.value)}
                        placeholder="Only if not configured server-side"
                        className="h-8 text-xs"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                variant="gradient"
                disabled={!kbId || startMutation.isPending}
                onClick={() => void handleStart()}
              >
                <Play className="h-3.5 w-3.5" />
                {startMutation.isPending ? "Starting…" : "Start evaluation"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function SwitchRow({
  label,
  description,
  checked,
  onCheckedChange,
  disabled,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className={cn("flex items-start justify-between gap-3", disabled && "opacity-60")}>
      <div className="min-w-0">
        <Label className="text-xs">{label}</Label>
        {description && <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{description}</p>}
      </div>
      <Switch checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} />
    </div>
  );
}

// ── Per-question table ──────────────────────────────────────────────────────

function PerQuestionTable({ questions }: { questions: EvaluationPerQuestion[] }) {
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);

  return (
    <div className="rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-6" />
            <TableHead>Question</TableHead>
            <TableHead className="hidden md:table-cell">Difficulty</TableHead>
            <TableHead className="w-14">Hit</TableHead>
            <TableHead className="w-16">Recall</TableHead>
            <TableHead className="hidden w-16 sm:table-cell">MRR</TableHead>
            <TableHead className="hidden w-16 sm:table-cell">nDCG</TableHead>
            <TableHead className="w-20">Retrieval</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {questions.map((q, i) => {
            const expanded = expandedIndex === i;
            return (
              <Fragment
                key={`${q.question}-${i}`}
              >
                <TableRow
                  className={cn("cursor-pointer", expanded && "bg-muted/50")}
                  onClick={() => setExpandedIndex(expanded ? null : i)}
                >
                  <TableCell>
                    {expanded ? (
                      <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                    )}
                  </TableCell>
                  <TableCell className="max-w-[280px]">
                    <p className="truncate text-xs font-medium" title={q.question}>
                      {q.question}
                    </p>
                    <div className="mt-0.5 flex items-center gap-1.5">
                      {q.fused && <Badge variant="violet" className="text-[10px]">Fused</Badge>}
                      {(q.generation_error || q.judge_error) && (
                        <Badge variant="warning" className="text-[10px]">Partial</Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-xs capitalize text-muted-foreground md:table-cell">
                    {q.difficulty}
                  </TableCell>
                  <TableCell>
                    {q.hit ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 text-destructive" />
                    )}
                  </TableCell>
                  <TableCell className="text-xs tabular-nums">{formatPercent(q.recall, 0)}</TableCell>
                  <TableCell className="hidden text-xs tabular-nums sm:table-cell">
                    {q.mrr.toFixed(2)}
                  </TableCell>
                  <TableCell className="hidden text-xs tabular-nums sm:table-cell">
                    {q.ndcg.toFixed(2)}
                  </TableCell>
                  <TableCell className="text-xs tabular-nums text-muted-foreground">
                    {formatDuration(q.retrieval_ms)}
                  </TableCell>
                </TableRow>
                {expanded && (
                  <TableRow key={`${q.question}-${i}-detail`} className="hover:bg-transparent">
                    <TableCell colSpan={8} className="bg-muted/30">
                      <div className="space-y-3 py-1">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                              Queries used
                            </p>
                            {q.queries_used.length > 0 ? (
                              <ul className="space-y-0.5">
                                {q.queries_used.map((query, qi) => (
                                  <li key={qi} className="text-xs text-muted-foreground">
                                    <span className="mr-1.5 font-mono text-[10px] text-indigo-500">{qi + 1}.</span>
                                    {query}
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="text-xs text-muted-foreground">—</p>
                            )}
                          </div>
                          <div>
                            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                              Top sources
                            </p>
                            {q.top_sources.length > 0 ? (
                              <ul className="space-y-0.5">
                                {q.top_sources.slice(0, 5).map((source, si) => (
                                  <li key={si} className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                                    <span className="truncate" title={source.document_filename}>
                                      {source.document_filename}
                                    </span>
                                    <span className="shrink-0 tabular-nums">
                                      {formatPercent(source.score, 0)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="text-xs text-muted-foreground">—</p>
                            )}
                          </div>
                        </div>
                        {q.answer_excerpt && (
                          <div>
                            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                              Answer excerpt
                            </p>
                            <blockquote className="whitespace-pre-wrap rounded-lg border border-border bg-background p-2 text-xs leading-snug text-muted-foreground">
                              {q.answer_excerpt}
                            </blockquote>
                          </div>
                        )}
                        {q.judge && (
                          <div>
                            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                              Judge · {q.judge.model}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant="indigo">Faithfulness {formatPercent(q.judge.faithfulness, 0)}</Badge>
                              <Badge variant="indigo">Relevance {formatPercent(q.judge.relevance, 0)}</Badge>
                            </div>
                            {q.judge.rationale && (
                              <p className="mt-1 text-xs leading-snug text-muted-foreground">{q.judge.rationale}</p>
                            )}
                          </div>
                        )}
                        {q.judge_error && (
                          <p className="text-xs text-amber-600 dark:text-amber-400">Judge error: {q.judge_error}</p>
                        )}
                        {q.generation_error && (
                          <p className="text-xs text-amber-600 dark:text-amber-400">
                            Generation error: {q.generation_error}
                          </p>
                        )}
                        <p className="text-[11px] text-muted-foreground">
                          Expected document: <span className="font-medium text-foreground">{q.expected_doc}</span>
                          {q.keywords.length > 0 && ` · keywords: ${q.keywords.join(", ")}`}
                        </p>
                      </div>
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

// ── Run report (expanded row) ───────────────────────────────────────────────

function MetricCard({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {icon}
        {label}
      </p>
      <p className="mt-1 text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}

function EvaluationRunReport({ runId }: { runId: string }) {
  const runQuery = useEvaluationRun(runId, { poll: true });
  const run = runQuery.data;

  if (runQuery.isPending) {
    return (
      <div className="space-y-2 px-1 py-3">
        <Skeleton className="h-16 w-full rounded-lg" />
        <Skeleton className="h-40 w-full rounded-lg" />
      </div>
    );
  }
  if (runQuery.isError || !run) {
    return (
      <div className="px-1 py-3">
        <ErrorState
          error={runQuery.error}
          title="Could not load the evaluation report"
          onRetry={() => void runQuery.refetch()}
        />
      </div>
    );
  }

  const results = run.results;

  return (
    <div className="space-y-4 px-1 py-3">
      {run.status === "running" && (
        <div className="flex items-center gap-2 rounded-lg border border-border px-3 py-2.5 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
          Generating grounded questions and retrieving…
        </div>
      )}
      {run.status === "failed" && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
          {run.error_message ?? "This evaluation run failed."}
        </div>
      )}

      {results && (
        <>
          {/* Retrieval metrics */}
          <div className="space-y-2">
            <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <Target className="h-3.5 w-3.5" />
              Retrieval metrics
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <MetricCard icon={<Target className="h-3 w-3" />} label="Recall@K" value={formatPercent(results.retrieval?.recall_at_k, 1)} />
              <MetricCard icon={<Gauge className="h-3 w-3" />} label="MRR" value={results.retrieval?.mrr != null ? results.retrieval.mrr.toFixed(2) : "—"} />
              <MetricCard icon={<Gauge className="h-3 w-3" />} label="nDCG@K" value={formatPercent(results.retrieval?.ndcg_at_k, 1)} />
              <MetricCard icon={<Target className="h-3 w-3" />} label="Precision@K" value={formatPercent(results.retrieval?.precision_at_k, 1)} />
            </div>
            {results.retrieval?.note && (
              <p className="text-[11px] text-muted-foreground">{results.retrieval.note}</p>
            )}
          </div>

          {/* Speed */}
          <div className="space-y-2">
            <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <Clock className="h-3.5 w-3.5" />
              Speed
            </p>
            <div className="grid grid-cols-3 gap-2">
              <MetricCard icon={<Clock className="h-3 w-3" />} label="Mean" value={formatDuration(results.speed?.retrieval_ms_mean)} />
              <MetricCard icon={<Clock className="h-3 w-3" />} label="p50" value={formatDuration(results.speed?.retrieval_ms_p50)} />
              <MetricCard icon={<Clock className="h-3 w-3" />} label="p95" value={formatDuration(results.speed?.retrieval_ms_p95)} />
            </div>
          </div>

          {/* Inference quality */}
          <div className="space-y-2">
            <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <Activity className="h-3.5 w-3.5" />
              Inference quality
              <Badge variant="muted" className="text-[10px] normal-case">opinionated</Badge>
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              {results.inference_quality?.faithfulness_mean != null && (
                <Badge variant="indigo">
                  Faithfulness {formatPercent(results.inference_quality.faithfulness_mean, 0)}
                </Badge>
              )}
              {results.inference_quality?.relevance_mean != null && (
                <Badge variant="indigo">
                  Relevance {formatPercent(results.inference_quality.relevance_mean, 0)}
                </Badge>
              )}
              {results.inference_quality?.scored_answers != null && (
                <Badge variant="muted">{results.inference_quality.scored_answers} answers scored</Badge>
              )}
            </div>
            {results.inference_quality?.note && (
              <p className="text-[11px] text-muted-foreground">{results.inference_quality.note}</p>
            )}
          </div>

          <Separator />

          {/* Per-question table */}
          <div className="space-y-2">
            <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <FlaskConical className="h-3.5 w-3.5" />
              Per-question results ({results.per_question?.length ?? 0})
            </p>
            <PerQuestionTable questions={results.per_question ?? []} />
          </div>
        </>
      )}
    </div>
  );
}

// ── History row ─────────────────────────────────────────────────────────────

function RunStatusChip({ status }: { status: EvaluationRunSummary["status"] }) {
  const variant = status === "completed" ? "success" : status === "failed" ? "danger" : "info";
  return (
    <Badge variant={variant} className="capitalize">
      {status === "running" && <Loader2 className="h-3 w-3 animate-spin" />}
      {titleCase(status)}
    </Badge>
  );
}

function EvaluationRunRow({ run }: { run: EvaluationRunSummary }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="rounded-xl border border-border bg-card">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40"
        aria-expanded={expanded}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate text-sm font-medium">{run.dataset_name}</p>
            <RunStatusChip status={run.status} />
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {run.mode} · top_k {run.top_k} · {run.question_count} questions · by {run.created_by} ·{" "}
            {formatDateTime(run.created_at)}
          </p>
        </div>
        {run.status === "completed" && (
          <div className="hidden shrink-0 items-center gap-1.5 sm:flex">
            <Badge variant="muted" className="tabular-nums">
              Recall {run.recall_at_k != null ? formatPercent(run.recall_at_k, 0) : "—"}
            </Badge>
            <Badge variant="muted" className="tabular-nums">
              MRR {run.mrr != null ? run.mrr.toFixed(2) : "—"}
            </Badge>
            <Badge variant="muted" className="tabular-nums">
              nDCG {run.ndcg_at_k != null ? formatPercent(run.ndcg_at_k, 0) : "—"}
            </Badge>
          </div>
        )}
        {expanded ? (
          <ChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
        )}
      </button>
      {expanded && <EvaluationRunReport runId={run.id} />}
    </div>
  );
}

// ── Tab ─────────────────────────────────────────────────────────────────────

export function EvaluationsTab() {
  const runsQuery = useEvaluationRuns(20);
  const [newOpen, setNewOpen] = useState(false);
  const runs = useMemo(() => runsQuery.data ?? [], [runsQuery.data]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          Benchmark retrieval quality on a knowledge base with auto-generated grounded questions.
        </p>
        <InfoPopover />
        <Button variant="gradient" size="sm" onClick={() => setNewOpen(true)}>
          <Beaker className="h-3.5 w-3.5" />
          New evaluation
        </Button>
      </div>

      {runsQuery.isPending ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-16 w-full rounded-xl" />
          ))}
        </div>
      ) : runsQuery.isError ? (
        <ErrorState error={runsQuery.error} onRetry={() => void runsQuery.refetch()} />
      ) : runs.length === 0 ? (
        <EmptyState
          icon={Beaker}
          title="No evaluation runs yet"
          description="Run an evaluation to measure recall, MRR and nDCG against auto-generated ground truth."
          action={
            <Button variant="gradient" size="sm" onClick={() => setNewOpen(true)}>
              <Play className="h-3.5 w-3.5" />
              Start one now
            </Button>
          }
        />
      ) : (
        <div className="space-y-2">
          {runs.map((run) => (
            <EvaluationRunRow key={run.id} run={run} />
          ))}
        </div>
      )}

      <NewEvaluationDialog open={newOpen} onOpenChange={setNewOpen} />
    </div>
  );
}
