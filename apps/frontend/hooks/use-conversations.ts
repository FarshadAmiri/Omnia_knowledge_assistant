"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, getErrorMessage } from "@/lib/api";
import { qk } from "@/lib/keys";
import type {
  Conversation,
  ConfigurationHistoryEntry,
  ConfigurationVersion,
  ConversationConfig,
  Execution,
  Message,
  Paginated,
} from "@/types/api";

const LISTS_STALE = 15_000;
const DETAIL_STALE = 10_000;

// ── Queries ─────────────────────────────────────────────────────────────────

export function useConversations(filters?: { assistant_id?: string; q?: string }) {
  return useQuery({
    queryKey: qk.conversations(filters),
    queryFn: ({ signal }) => api.get<Conversation[]>("/conversations", filters, signal),
    staleTime: LISTS_STALE,
  });
}

export function useConversation(id: string | null) {
  return useQuery({
    queryKey: qk.conversation(id ?? ""),
    queryFn: ({ signal }) => api.get<Conversation>(`/conversations/${id}`, undefined, signal),
    enabled: Boolean(id),
    staleTime: DETAIL_STALE,
  });
}

export function useMessages(conversationId: string | null) {
  return useQuery({
    queryKey: qk.messages(conversationId ?? ""),
    queryFn: ({ signal }) => api.get<Message[]>(`/conversations/${conversationId}/messages`, undefined, signal),
    enabled: Boolean(conversationId),
    staleTime: DETAIL_STALE,
  });
}

export function useConfiguration(conversationId: string | null) {
  return useQuery({
    queryKey: qk.configuration(conversationId ?? ""),
    queryFn: ({ signal }) =>
      api.get<ConfigurationVersion>(`/conversations/${conversationId}/configuration`, undefined, signal),
    enabled: Boolean(conversationId),
    staleTime: DETAIL_STALE,
  });
}

export function useConfigurationVersions(conversationId: string | null) {
  return useQuery({
    queryKey: qk.configurationVersions(conversationId ?? ""),
    queryFn: ({ signal }) =>
      api.get<ConfigurationHistoryEntry[]>(`/conversations/${conversationId}/configurations`, undefined, signal),
    enabled: Boolean(conversationId),
    staleTime: 30_000,
  });
}

// ── Mutations ───────────────────────────────────────────────────────────────

export function useCreateConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      title?: string;
      assistant_id?: string;
      organization_id?: string;
      /** Addendum 4 — incognito is a per-conversation mode; new chats default to false. */
      incognito?: boolean;
    }) => api.post<Conversation>("/conversations", body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    },
  });
}

/**
 * PATCH /conversations/{id} — Addendum 4 made title optional and added
 * {incognito}: both fields are now optional in the body.
 */
export function useUpdateConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { conversationId: string; data: { title?: string; incognito?: boolean } }) =>
      api.patch<Conversation>(`/conversations/${input.conversationId}`, input.data),
    onSuccess: (conversation) => {
      queryClient.setQueryData(qk.conversation(conversation.id), conversation);
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    },
    onError: (error) => toast.error("Update failed", { description: getErrorMessage(error) }),
  });
}

export function useDeleteConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (conversationId: string) => api.delete<void>(`/conversations/${conversationId}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    },
    onError: (error) => toast.error("Delete failed", { description: getErrorMessage(error) }),
  });
}

export function useSaveConfiguration(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (configuration: ConversationConfig) =>
      api.put<ConfigurationVersion>(`/conversations/${conversationId}/configuration`, configuration),
    onSuccess: (data) => {
      queryClient.setQueryData(qk.configuration(conversationId), data);
      void queryClient.invalidateQueries({ queryKey: qk.configurationVersions(conversationId) });
    },
    onError: (error) => toast.error("Save configuration failed", { description: getErrorMessage(error) }),
  });
}

export function useExecutionsForConversation(conversationId: string) {
  return useQuery({
    queryKey: qk.executions({ conversation_id: conversationId, page_size: 50 }),
    queryFn: ({ signal }) =>
      api.get<Paginated<Execution>>("/executions", { conversation_id: conversationId, page_size: 50 }, signal),
    staleTime: DETAIL_STALE,
  });
}
