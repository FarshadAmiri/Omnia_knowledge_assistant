"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, getErrorMessage } from "@/lib/api";
import { qk } from "@/lib/keys";
import type {
  EvaluationRunDetail,
  EvaluationRunSummary,
  StartEvaluationBody,
  StartEvaluationResponse,
} from "@/types/api";

const LIST_STALE = 10_000;
/** Contract: poll GET /admin/evaluations/runs/{id} while status === "running". */
export const EVALUATION_POLL_MS = 3_000;

// ── Queries ─────────────────────────────────────────────────────────────────

export function useEvaluationRuns(limit = 20) {
  return useQuery({
    queryKey: qk.evaluationRuns(limit),
    queryFn: ({ signal }) =>
      api.get<EvaluationRunSummary[]>("/admin/evaluations/runs", { limit }, signal),
    staleTime: LIST_STALE,
    // Keep the history list fresh while any run is in flight.
    refetchInterval: (query) => {
      const data = query.state.data as EvaluationRunSummary[] | undefined;
      return data?.some((run) => run.status === "running") ? EVALUATION_POLL_MS : false;
    },
  });
}

export function useEvaluationRun(id: string | null, options: { poll?: boolean } = {}) {
  const { poll = false } = options;
  return useQuery({
    queryKey: qk.evaluationRun(id ?? ""),
    queryFn: ({ signal }) =>
      api.get<EvaluationRunDetail>(`/admin/evaluations/runs/${id}`, undefined, signal),
    enabled: Boolean(id),
    staleTime: 5_000,
    refetchInterval: poll
      ? (query) => (query.state.data?.status === "running" ? EVALUATION_POLL_MS : false)
      : false,
  });
}

// ── Mutations ───────────────────────────────────────────────────────────────

export function useStartEvaluation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: StartEvaluationBody) =>
      api.post<StartEvaluationResponse>("/admin/evaluations/runs", body),
    onSuccess: () => {
      toast.info("Evaluation started", {
        description: "Grounded questions are being generated and retrieved against the KB.",
      });
      void queryClient.invalidateQueries({ queryKey: ["admin", "evaluations"] });
    },
    onError: (error) => toast.error("Could not start evaluation", { description: getErrorMessage(error) }),
  });
}
