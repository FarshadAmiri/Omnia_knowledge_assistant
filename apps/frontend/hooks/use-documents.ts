"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, getErrorMessage } from "@/lib/api";
import { qk } from "@/lib/keys";
import type { Chunk, Document, DocumentVersion, Paginated } from "@/types/api";

const LISTS_STALE = 15_000;
const DETAIL_STALE = 5_000;

export type DocumentFilters = {
  kb_id?: string;
  status?: string;
  q?: string;
  page?: number;
  page_size?: number;
};

// ── Queries ─────────────────────────────────────────────────────────────────

export function useDocuments(filters: DocumentFilters) {
  return useQuery({
    queryKey: qk.documents(filters),
    queryFn: ({ signal }) => api.get<Paginated<Document>>("/documents", filters, signal),
    staleTime: LISTS_STALE,
    refetchInterval: (query) => {
      const data = query.state.data as Paginated<Document> | undefined;
      if (!data?.items) return false;
      const busy = data.items.some(
        (d) => d.status === "pending" || d.status === "processing" ||
          (d.job && (d.job.status === "queued" || d.job.status === "running")),
      );
      return busy ? 4_000 : false;
    },
  });
}

export function useDocument(id: string | null) {
  return useQuery({
    queryKey: qk.document(id ?? ""),
    queryFn: ({ signal }) => api.get<Document>(`/documents/${id}`, undefined, signal),
    enabled: Boolean(id),
    staleTime: DETAIL_STALE,
  });
}

export function useDocumentVersions(id: string | null) {
  return useQuery({
    queryKey: qk.documentVersions(id ?? ""),
    queryFn: ({ signal }) => api.get<DocumentVersion[]>(`/documents/${id}/versions`, undefined, signal),
    enabled: Boolean(id),
    staleTime: 30_000,
  });
}

export function useDocumentChunks(id: string | null, page: number) {
  return useQuery({
    queryKey: qk.documentChunks(id ?? "", page),
    queryFn: ({ signal }) => api.get<Paginated<Chunk>>(`/documents/${id}/chunks`, { page }, signal),
    enabled: Boolean(id),
    staleTime: 30_000,
  });
}

// ── Mutations ───────────────────────────────────────────────────────────────

export type UploadChunkingOverride = {
  strategy: "recursive" | "fixed" | "structure";
  chunk_size: number;
  chunk_overlap: number;
};

export function useUploadDocument() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      file: File;
      kbId: string;
      chunking?: UploadChunkingOverride;
      docMetadata?: string;
      signal?: AbortSignal;
    }) => {
      const { file, kbId, chunking, docMetadata, signal } = input;
      const formData = new FormData();
      formData.append("file", file);
      formData.append("kb_id", kbId);
      if (chunking) formData.append("chunking", JSON.stringify(chunking));
      if (docMetadata) formData.append("doc_metadata", docMetadata);
      // Contract: 201 { document }
      return api.upload<{ document: Document }>("/documents/upload", formData, signal);
    },
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: ["documents"] });
      void queryClient.invalidateQueries({ queryKey: qk.knowledgeBase(variables.kbId) });
      void queryClient.invalidateQueries({ queryKey: ["knowledge-bases"] });
      void queryClient.invalidateQueries({ queryKey: ["analytics"] });
    },
    onError: (error) => toast.error("Upload failed", { description: getErrorMessage(error) }),
  });
}

export function useDeleteDocument() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (doc: Document) => api.delete<void>(`/documents/${doc.id}`),
    onSuccess: (_data, doc) => {
      void queryClient.invalidateQueries({ queryKey: ["documents"] });
      void queryClient.invalidateQueries({ queryKey: qk.knowledgeBase(doc.knowledge_base_id) });
      void queryClient.invalidateQueries({ queryKey: ["analytics"] });
    },
    onError: (error) => toast.error("Delete failed", { description: getErrorMessage(error) }),
  });
}

export function useReprocessDocument() {
  const queryClient = useQueryClient();
  return useMutation({
    // Contract: 201 { job }
    mutationFn: (doc: Document) => api.post<{ job: Document["job"] }>(`/documents/${doc.id}/reprocess`),
    onSuccess: (_data, doc) => {
      toast.info("Reprocessing started", { description: doc.filename });
      void queryClient.invalidateQueries({ queryKey: ["documents"] });
      void queryClient.invalidateQueries({ queryKey: qk.document(doc.id) });
    },
    onError: (error) => toast.error("Reprocess failed", { description: getErrorMessage(error) }),
  });
}
