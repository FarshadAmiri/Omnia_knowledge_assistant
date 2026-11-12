"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, getErrorMessage } from "@/lib/api";
import { qk } from "@/lib/keys";
import type { Assistant, AssistantTool, ConversationConfig } from "@/types/api";

const LISTS_STALE = 15_000;
const DETAIL_STALE = 10_000;

// ── Queries ─────────────────────────────────────────────────────────────────

export function useAssistants(organizationId?: string) {
  return useQuery({
    queryKey: qk.assistants(organizationId),
    queryFn: ({ signal }) => api.get<Assistant[]>("/assistants", { organization_id: organizationId }, signal),
    staleTime: LISTS_STALE,
  });
}

export function useAssistant(id: string | null) {
  return useQuery({
    queryKey: qk.assistant(id ?? ""),
    queryFn: ({ signal }) => api.get<Assistant>(`/assistants/${id}`, undefined, signal),
    enabled: Boolean(id),
    staleTime: DETAIL_STALE,
  });
}

// ── Mutations ───────────────────────────────────────────────────────────────

export type CreateAssistantBody = {
  organization_id: string;
  name: string;
  description?: string;
  system_prompt?: string;
  visibility: "private" | "organization";
  default_configuration?: ConversationConfig;
};

export type UpdateAssistantBody = {
  name?: string;
  description?: string;
  system_prompt?: string;
  status?: "active" | "disabled";
  default_configuration?: ConversationConfig;
};

export function useCreateAssistant() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateAssistantBody) => api.post<Assistant>("/assistants", body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["assistants"] });
    },
    onError: (error) => toast.error("Create failed", { description: getErrorMessage(error) }),
  });
}

export function useUpdateAssistant(assistantId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateAssistantBody) => api.patch<Assistant>(`/assistants/${assistantId}`, body),
    onSuccess: (assistant) => {
      queryClient.setQueryData(qk.assistant(assistantId), assistant);
      void queryClient.invalidateQueries({ queryKey: ["assistants"] });
    },
    onError: (error) => toast.error("Update failed", { description: getErrorMessage(error) }),
  });
}

export function useDeleteAssistant() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (assistantId: string) => api.delete<void>(`/assistants/${assistantId}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["assistants"] });
    },
    onError: (error) => toast.error("Delete failed", { description: getErrorMessage(error) }),
  });
}

export function useSetAssistantKbs(assistantId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (knowledgeBaseIds: string[]) =>
      api.put<Assistant>(`/assistants/${assistantId}/knowledge-bases`, { knowledge_base_ids: knowledgeBaseIds }),
    onSuccess: (assistant) => {
      queryClient.setQueryData(qk.assistant(assistantId), assistant);
      void queryClient.invalidateQueries({ queryKey: ["assistants"] });
    },
    onError: (error) => toast.error("Failed to update knowledge bases", { description: getErrorMessage(error) }),
  });
}

export function useSetAssistantTools(assistantId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (tools: AssistantTool[]) => api.put<Assistant>(`/assistants/${assistantId}/tools`, { tools }),
    onSuccess: (assistant) => {
      queryClient.setQueryData(qk.assistant(assistantId), assistant);
      void queryClient.invalidateQueries({ queryKey: ["assistants"] });
    },
    onError: (error) => toast.error("Failed to update tools", { description: getErrorMessage(error) }),
  });
}
