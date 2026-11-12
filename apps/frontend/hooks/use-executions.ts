"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, getErrorMessage } from "@/lib/api";
import { qk } from "@/lib/keys";
import { useExecutionStore } from "@/stores/execution";
import type {
  ClarifyRequest,
  ClarifyResponse,
  Execution,
  ExecutionEvent,
  ExecutionSource,
  ExecutionTrace,
  Paginated,
} from "@/types/api";

const DETAIL_STALE = 10_000;

// ── Queries ─────────────────────────────────────────────────────────────────

export type ExecutionFilters = {
  conversation_id?: string;
  status?: string;
  page?: number;
  page_size?: number;
};

export function useExecutions(filters: ExecutionFilters) {
  return useQuery({
    queryKey: qk.executions(filters),
    queryFn: ({ signal }) => api.get<Paginated<Execution>>("/executions", filters, signal),
    staleTime: DETAIL_STALE,
  });
}

export function useExecution(id: string | null) {
  return useQuery({
    queryKey: qk.execution(id ?? ""),
    queryFn: ({ signal }) => api.get<Execution>(`/executions/${id}`, undefined, signal),
    enabled: Boolean(id),
    staleTime: DETAIL_STALE,
  });
}

export function useExecutionEvents(id: string | null, enabled = true) {
  return useQuery({
    queryKey: qk.executionEvents(id ?? ""),
    queryFn: ({ signal }) =>
      api.get<{ items: ExecutionEvent[]; last_seq: number }>(
        `/executions/${id}/events`,
        { after_seq: 0 },
        signal,
      ),
    enabled: Boolean(id) && enabled,
    staleTime: 5_000,
  });
}

export function useExecutionSources(id: string | null, enabled = true) {
  return useQuery({
    queryKey: qk.executionSources(id ?? ""),
    queryFn: ({ signal }) => api.get<ExecutionSource[]>(`/executions/${id}/sources`, undefined, signal),
    enabled: Boolean(id) && enabled,
    staleTime: 60_000,
  });
}

/** Structured, UI-ready trace — GET /executions/{id}/trace (v2). */
export function useExecutionTrace(id: string | null, enabled = true) {
  return useQuery({
    queryKey: qk.executionTrace(id ?? ""),
    queryFn: ({ signal }) => api.get<ExecutionTrace>(`/executions/${id}/trace`, undefined, signal),
    enabled: Boolean(id) && enabled,
    staleTime: 10_000,
    // Live-refresh while the execution has not reached a terminal state.
    refetchInterval: (query) => {
      const status = query.state.data?.execution.status;
      return status === "queued" || status === "running" || status === "waiting_input"
        ? 3_000
        : false;
    },
  });
}

// ── Mutations ───────────────────────────────────────────────────────────────

export type StartExecutionResult = {
  execution_id: string;
  user_message_id: string;
  conversation_id: string;
};

export function useStartExecution() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { conversation_id: string; content: string }) =>
      api.post<StartExecutionResult>("/executions", body),
    onError: (error) => toast.error("Failed to start", { description: getErrorMessage(error) }),
  });
}

export function useCancelExecution() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (executionId: string) =>
      api.post<{ execution: Execution }>(`/executions/${executionId}/cancel`),
    onSuccess: (_data, executionId) => {
      toast.info("Cancellation requested");
      void queryClient.invalidateQueries({ queryKey: ["executions"] });
      void queryClient.invalidateQueries({ queryKey: qk.execution(executionId) });
    },
    onError: (error) => toast.error("Cancel failed", { description: getErrorMessage(error) }),
  });
}

/**
 * Answer a pending clarification (or skip the remaining ones with
 * stop_asking) — POST /executions/{id}/clarify (v2). The execution's
 * status returns to "queued" and the WS socket resumes delivering events.
 */
export function useClarifyExecution() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { executionId: string; body: ClarifyRequest }) =>
      api.post<ClarifyResponse>(`/executions/${input.executionId}/clarify`, input.body),
    onSuccess: (_data, input) => {
      // Drop the pending question immediately; the socket confirms with
      // clarification.answered + execution.status "queued".
      useExecutionStore.getState().resolveWaiting(input.executionId);
      void queryClient.invalidateQueries({ queryKey: ["executions"] });
      void queryClient.invalidateQueries({ queryKey: qk.execution(input.executionId) });
      void queryClient.invalidateQueries({ queryKey: qk.executionTrace(input.executionId) });
    },
    onError: (error) => toast.error("Could not submit clarification", { description: getErrorMessage(error) }),
  });
}
