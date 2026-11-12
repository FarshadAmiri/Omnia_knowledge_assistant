"use client";

import { useMemo, useState } from "react";
import { MoreHorizontal, Search, Trash2, Eye, RefreshCw, FileText, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/error-state";
import { EmptyState } from "@/components/empty-state";
import { Pagination } from "@/components/pagination";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DocumentStatusBadge, JobStatusBadge } from "@/components/status-badge";
import { UploadDialog } from "@/components/knowledge/upload-dialog";
import { ChunksDialog, DownloadDocumentButton } from "@/components/knowledge/chunks-dialog";
import {
  useDeleteDocument,
  useDocuments,
  useReprocessDocument,
} from "@/hooks/use-documents";
import type { Document } from "@/types/api";
import { formatBytes, timeAgo } from "@/lib/utils";
import { PAGE_SIZE } from "@/lib/constants";

type DocumentTableProps = {
  kbId: string;
  kbName: string;
  canUpload: boolean;
};

export function DocumentTable({ kbId, kbName, canUpload }: DocumentTableProps) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [chunksTarget, setChunksTarget] = useState<Document | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Document | null>(null);

  const deleteMutation = useDeleteDocument();
  const reprocessMutation = useReprocessDocument();

  const filters = useMemo(
    () => ({ kb_id: kbId, q: search.trim() || undefined, page, page_size: PAGE_SIZE }),
    [kbId, search, page],
  );
  const documentsQuery = useDocuments(filters);

  const documents = documentsQuery.data?.items ?? [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search documents"
            className="h-8 pl-8 text-xs"
          />
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void documentsQuery.refetch()}
            disabled={documentsQuery.isFetching}
          >
            <RefreshCw className={"h-3.5 w-3.5" + (documentsQuery.isFetching ? " animate-spin" : "")} />
            Refresh
          </Button>
          {canUpload && (
            <Button variant="gradient" size="sm" onClick={() => setUploadOpen(true)}>
              <Upload className="h-3.5 w-3.5" />
              Upload
            </Button>
          )}
        </div>
      </div>

      {documentsQuery.isPending ? (
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full rounded-lg" />
          ))}
        </div>
      ) : documentsQuery.isError ? (
        <ErrorState error={documentsQuery.error} onRetry={() => void documentsQuery.refetch()} />
      ) : documents.length === 0 ? (
        <EmptyState
          icon={FileText}
          title={search ? "No matching documents" : "No documents yet"}
          description={
            search
              ? "Try a different search term."
              : "Upload PDF, DOCX, Markdown or text files to build this knowledge base."
          }
          action={
            canUpload && !search ? (
              <Button variant="gradient" size="sm" onClick={() => setUploadOpen(true)}>
                <Upload className="h-3.5 w-3.5" />
                Upload documents
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="rounded-xl border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>File</TableHead>
                  <TableHead className="hidden sm:table-cell">Status</TableHead>
                  <TableHead className="hidden md:table-cell">Version</TableHead>
                  <TableHead className="hidden lg:table-cell">Size</TableHead>
                  <TableHead className="hidden lg:table-cell">Updated</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {documents.map((doc) => {
                  const busy =
                    doc.status === "pending" ||
                    doc.status === "processing" ||
                    (doc.job !== null && (doc.job.status === "queued" || doc.job.status === "running"));
                  return (
                    <TableRow key={doc.id}>
                      <TableCell className="max-w-[280px]">
                        <div className="flex items-center gap-2.5">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10">
                            <FileText className="h-4 w-4 text-indigo-500" />
                          </div>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium" title={doc.filename}>
                              {doc.filename}
                            </p>
                            {doc.error_message && (
                              <p className="truncate text-xs text-destructive" title={doc.error_message}>
                                {doc.error_message}
                              </p>
                            )}
                            {doc.job && !doc.error_message && (
                              <div className="mt-0.5">
                                <JobStatusBadge status={doc.job.status} progress={doc.job.progress} />
                              </div>
                            )}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <DocumentStatusBadge status={doc.status} />
                      </TableCell>
                      <TableCell className="hidden tabular-nums md:table-cell">v{doc.current_version}</TableCell>
                      <TableCell className="hidden tabular-nums lg:table-cell">
                        {formatBytes(doc.file_size)}
                      </TableCell>
                      <TableCell className="hidden text-sm text-muted-foreground lg:table-cell">
                        {timeAgo(doc.updated_at)}
                      </TableCell>
                      <TableCell>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon-sm" aria-label="Document actions">
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-44">
                            <DropdownMenuItem onSelect={() => setChunksTarget(doc)}>
                              <Eye className="h-4 w-4" />
                              View chunks
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() => {
                                void reprocessMutation.mutateAsync(doc);
                              }}
                              disabled={busy}
                            >
                              <RefreshCw className="h-4 w-4" />
                              Reprocess
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem destructive onSelect={() => setDeleteTarget(doc)}>
                              <Trash2 className="h-4 w-4" />
                              Delete
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <Pagination
            page={page}
            pageSize={PAGE_SIZE}
            total={documentsQuery.data?.total ?? 0}
            onPageChange={setPage}
          />
        </>
      )}

      <UploadDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        kbId={kbId}
        kbName={kbName}
      />
      <ChunksDialog
        open={chunksTarget !== null}
        onOpenChange={(open) => !open && setChunksTarget(null)}
        document={chunksTarget}
      />
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title="Delete document?"
        description={`“${deleteTarget?.filename ?? ""}”, its versions, and all embedded vectors will be permanently removed.`}
        confirmLabel="Delete"
        destructive
        loading={deleteMutation.isPending}
        onConfirm={() => {
          if (!deleteTarget) return;
          void deleteMutation.mutateAsync(deleteTarget).then(() => {
            toast.success("Document deleted", { description: deleteTarget.filename });
            setDeleteTarget(null);
          });
        }}
      />
    </div>
  );
}
