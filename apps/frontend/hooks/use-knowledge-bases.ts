"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, getErrorMessage } from "@/lib/api";
import { qk } from "@/lib/keys";
import type { ChunkingConfig, KnowledgeBase, KbPermission } from "@/types/api";

const LISTS_STALE = 15_000;
const DETAIL_STALE = 10_000;

// ── Queries ─────────────────────────────────────────────────────────────────

export function useKnowledgeBases(filters?: { organization_id?: string; mine?: boolean }) {
  return useQuery({
    queryKey: qk.knowledgeBases(filters),
    queryFn: ({ signal }) => api.get<KnowledgeBase[]>("/knowledge-bases", filters, signal),
    staleTime: LISTS_STALE,
  });
}

export function useKnowledgeBase(id: string | null) {
  return useQuery({
    queryKey: qk.knowledgeBase(id ?? ""),
    queryFn: ({ signal }) => api.get<KnowledgeBase>(`/knowledge-bases/${id}`, undefined, signal),
    enabled: Boolean(id),
    staleTime: DETAIL_STALE,
  });
}

export function useKbPermissions(kbId: string | null) {
  return useQuery({
    queryKey: qk.kbPermissions(kbId ?? ""),
    queryFn: ({ signal }) => api.get<KbPermission[]>(`/knowledge-bases/${kbId}/permissions`, undefined, signal),
    enabled: Boolean(kbId),
    staleTime: LISTS_STALE,
  });
}

// ── Mutations ───────────────────────────────────────────────────────────────

export type CreateKbBody = {
  organization_id: string;
  name: string;
  description?: string;
  visibility: "private" | "organization";
  chunking?: ChunkingConfig;
};

export function useCreateKnowledgeBase() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateKbBody) => api.post<KnowledgeBase>("/knowledge-bases", body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["knowledge-bases"] });
      void queryClient.invalidateQueries({ queryKey: ["analytics"] });
    },
    onError: (error) => toast.error("Create failed", { description: getErrorMessage(error) }),
  });
}

export function useUpdateKnowledgeBase(kbId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { name?: string; description?: string | null }) =>
      api.patch<KnowledgeBase>(`/knowledge-bases/${kbId}`, body),
    onSuccess: (kb) => {
      queryClient.setQueryData(qk.knowledgeBase(kbId), kb);
      void queryClient.invalidateQueries({ queryKey: ["knowledge-bases"] });
    },
    onError: (error) => toast.error("Update failed", { description: getErrorMessage(error) }),
  });
}

export function useDeleteKnowledgeBase() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (kbId: string) => api.delete<void>(`/knowledge-bases/${kbId}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["knowledge-bases"] });
      void queryClient.invalidateQueries({ queryKey: ["documents"] });
      void queryClient.invalidateQueries({ queryKey: ["analytics"] });
    },
    onError: (error) => toast.error("Delete failed", { description: getErrorMessage(error) }),
  });
}

export function useGrantPermission(kbId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { principal_type: "user" | "team"; principal_id: string; permission: string }) =>
      api.post<KbPermission>(`/knowledge-bases/${kbId}/permissions`, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.kbPermissions(kbId) });
    },
    onError: (error) => toast.error("Grant failed", { description: getErrorMessage(error) }),
  });
}

export function useRevokePermission(kbId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (permissionId: string) =>
      api.delete<void>(`/knowledge-bases/${kbId}/permissions/${permissionId}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.kbPermissions(kbId) });
    },
    onError: (error) => toast.error("Revoke failed", { description: getErrorMessage(error) }),
  });
}
