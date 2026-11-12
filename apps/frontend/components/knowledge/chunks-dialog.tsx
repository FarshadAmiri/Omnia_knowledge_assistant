"use client";

import { useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Layers,
} from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/error-state";
import { useDocumentChunks } from "@/hooks/use-documents";
import type { Document } from "@/types/api";
import { formatNumber } from "@/lib/utils";

type ChunksDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  document: Document | null;
};

export function ChunksDialog({ open, onOpenChange, document }: ChunksDialogProps) {
  const [page, setPage] = useState(1);
  const chunksQuery = useDocumentChunks(open ? document?.id ?? null : null, page);

  const total = chunksQuery.data?.total ?? 0;
  const pageSize = chunksQuery.data?.page_size ?? 25;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[80vh] max-w-2xl flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-indigo-500" />
            Chunks — {document?.filename ?? ""}
          </DialogTitle>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {chunksQuery.isPending && (
            <div className="space-y-3">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-24 w-full rounded-lg" />
              ))}
            </div>
          )}
          {chunksQuery.isError && (
            <ErrorState error={chunksQuery.error} onRetry={() => void chunksQuery.refetch()} />
          )}
          {(chunksQuery.data?.items ?? []).map((chunk) => (
            <div key={chunk.id} className="rounded-lg border border-border p-3">
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <Badge variant="indigo">#{chunk.chunk_index}</Badge>
                {chunk.page_number != null && <Badge variant="muted">Page {chunk.page_number}</Badge>}
                {chunk.heading && <Badge variant="outline">{chunk.heading}</Badge>}
                <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                  {formatNumber(chunk.token_count)} tokens
                </span>
              </div>
              <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">
                {chunk.content}
              </p>
            </div>
          ))}
          {!chunksQuery.isPending && (chunksQuery.data?.items ?? []).length === 0 && (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No chunks yet — the document may still be processing.
            </p>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border pt-3">
          <span className="text-xs tabular-nums text-muted-foreground">
            {total} chunks · page {page} / {totalPages}
          </span>
          <div className="flex gap-1.5">
            <Button
              variant="outline"
              size="icon-sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              aria-label="Previous chunks page"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
              aria-label="Next chunks page"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function DownloadDocumentButton({ documentId }: { documentId: string }) {
  // /documents/{id}/download 302-redirects to a presigned URL; plain navigation works.
  const href = `/api/v1/documents/${documentId}/download`;
  return (
    <Button variant="ghost" size="icon-sm" asChild title="Download original file">
      <a href={href} aria-label="Download document">
        <Download className="h-4 w-4" />
      </a>
    </Button>
  );
}
