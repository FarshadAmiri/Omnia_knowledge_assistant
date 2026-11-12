"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, getErrorMessage } from "@/lib/api";
import { qk } from "@/lib/keys";
import type { MemoryItem, Paginated } from "@/types/api";

const LISTS_STALE = 15_000;

// ── Queries ─────────────────────────────────────────────────────────────────

export type MemoryFilters = { q?: string; page?: number };

/** GET /memories?q=&page= — server-side search over the user's own memories. */
export function useMemories(filters: MemoryFilters, options?: { enabled?: boolean }) {
  const normalized: MemoryFilters = {
    q: filters.q && filters.q.trim() !== "" ? filters.q.trim() : undefined,
    page: filters.page ?? 1,
  };
  return useQuery({
    queryKey: qk.memories(normalized),
    queryFn: ({ signal }) => api.get<Paginated<MemoryItem>>("/memories", normalized, signal),
    staleTime: LISTS_STALE,
    enabled: options?.enabled ?? true,
  });
}

// ── Mutations ───────────────────────────────────────────────────────────────

/** PATCH /memories/{id} {content} — the memory's source becomes "manual". */
export function useUpdateMemory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; content: string }) =>
      api.patch<MemoryItem>(`/memories/${input.id}`, { content: input.content }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["memories"] });
      toast.success("Memory updated");
    },
    onError: (error) => toast.error("Update failed", { description: getErrorMessage(error) }),
  });
}

/** DELETE /memories/{id} → 204. */
export function useDeleteMemory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/memories/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["memories"] });
      toast.success("Memory deleted");
    },
    onError: (error) => toast.error("Delete failed", { description: getErrorMessage(error) }),
  });
}
