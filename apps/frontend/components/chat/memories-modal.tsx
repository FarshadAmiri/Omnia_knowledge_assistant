"use client";

import { useEffect, useState } from "react";
import { Brain, Check, Pencil, Search, Sparkles, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Pagination } from "@/components/pagination";
import { useDeleteMemory, useMemories, useUpdateMemory } from "@/hooks/use-memories";
import type { MemoryItem } from "@/types/api";
import { timeAgo } from "@/lib/utils";

const MEMORIES_PAGE_SIZE = 25;

function SourceChip({ source }: { source: MemoryItem["source"] }) {
  return (
    <Badge variant={source === "manual" ? "indigo" : "muted"} className="text-[10px]">
      {source === "manual" ? "Manual" : "Extracted"}
    </Badge>
  );
}

function MemoryRow({
  memory,
  editing,
  editValue,
  saving,
  onEditStart,
  onEditChange,
  onEditCancel,
  onEditSave,
  onDelete,
}: {
  memory: MemoryItem;
  editing: boolean;
  editValue: string;
  saving: boolean;
  onEditStart: () => void;
  onEditChange: (value: string) => void;
  onEditCancel: () => void;
  onEditSave: () => void;
  onDelete: () => void;
}) {
  if (editing) {
    return (
      <div className="space-y-2 rounded-lg border border-indigo-500/40 bg-indigo-500/5 p-3">
        <Textarea
          value={editValue}
          onChange={(e) => onEditChange(e.target.value)}
          disabled={saving}
          autoFocus
          className="min-h-[60px] text-sm"
        />
        <div className="flex items-center justify-between gap-2">
          <SourceChip source={memory.source} />
          <div className="flex gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11px]"
              onClick={onEditCancel}
              disabled={saving}
            >
              <X className="h-3.5 w-3.5" />
              Cancel
            </Button>
            <Button
              variant="gradient"
              size="sm"
              className="h-7 gap-1 px-2 text-[11px]"
              onClick={onEditSave}
              disabled={saving || editValue.trim().length === 0}
            >
              <Check className="h-3.5 w-3.5" />
              Save
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="group flex items-start gap-2 rounded-lg border border-border p-3 transition-colors hover:bg-accent/50">
      <div className="min-w-0 flex-1 space-y-1">
        <p className="break-words text-sm leading-snug">{memory.content}</p>
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          <SourceChip source={memory.source} />
          <span>Updated {timeAgo(memory.updated_at)}</span>
        </div>
      </div>
      <div className="flex shrink-0 gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Edit memory"
          title="Edit memory"
          onClick={onEditStart}
        >
          <Pencil className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Delete memory"
          title="Delete memory"
          className="text-muted-foreground hover:text-destructive"
          onClick={onDelete}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}

type MemoriesModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function MemoriesModal({ open, onOpenChange }: MemoriesModalProps) {
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<MemoryItem | null>(null);

  const listQuery = useMemories({ q, page }, { enabled: open });
  const updateMutation = useUpdateMemory();
  const deleteMutation = useDeleteMemory();

  // Debounced server-side search (300 ms); resets pagination.
  useEffect(() => {
    const t = window.setTimeout(() => setQ(search.trim()), 300);
    return () => window.clearTimeout(t);
  }, [search]);
  useEffect(() => {
    setPage(1);
  }, [q]);

  // Fresh state every time the modal opens.
  useEffect(() => {
    if (!open) return;
    setSearch("");
    setQ("");
    setPage(1);
    setEditingId(null);
    setEditValue("");
    setDeleteTarget(null);
  }, [open]);

  const memories = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;

  function startEdit(memory: MemoryItem) {
    setEditingId(memory.id);
    setEditValue(memory.content);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditValue("");
  }

  function saveEdit() {
    if (!editingId || editValue.trim().length === 0) return;
    void updateMutation
      .mutateAsync({ id: editingId, content: editValue.trim() })
      .then(() => cancelEdit())
      .catch(() => undefined); // error already toasted by the mutation
  }

  function confirmDelete() {
    if (!deleteTarget) return;
    void deleteMutation
      .mutateAsync(deleteTarget.id)
      .then(() => setDeleteTarget(null))
      .catch(() => undefined); // error already toasted by the mutation
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[85vh] w-full max-w-2xl flex-col gap-0 overflow-hidden p-0">
          {/* Header */}
          <div className="shrink-0 space-y-2 border-b border-border px-5 py-4 pr-14">
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <Brain className="h-4 w-4 text-indigo-500" />
              My memories
            </DialogTitle>
            <DialogDescription className="text-xs leading-snug">
              Durable facts NEXUS remembers about you across chats. They are never stored from
              incognito chats.
            </DialogDescription>
            <div className="relative pt-1">
              <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search memories"
                className="h-8 pl-8 text-xs"
              />
            </div>
          </div>

          {/* Scrollable body */}
          <div className="min-h-0 w-full flex-1 overflow-x-hidden overflow-y-auto">
            <div className="space-y-2 px-5 py-4">
              {listQuery.isPending ? (
                <div className="space-y-2 py-1">
                  <Skeleton className="h-16 w-full rounded-lg" />
                  <Skeleton className="h-16 w-full rounded-lg" />
                  <Skeleton className="h-16 w-full rounded-lg" />
                </div>
              ) : listQuery.isError ? (
                <ErrorState
                  error={listQuery.error}
                  title="Could not load memories"
                  onRetry={() => void listQuery.refetch()}
                  className="py-6"
                />
              ) : memories.length === 0 ? (
                <EmptyState
                  icon={Sparkles}
                  title={q ? "No matching memories" : "No memories yet"}
                  description={
                    q
                      ? "Try a different search term."
                      : "Memories are durable facts NEXUS learns from your chats (never from incognito chats). Search, edit or delete them anytime."
                  }
                  className="border-none bg-transparent py-8"
                />
              ) : (
                <>
                  {memories.map((memory) => (
                    <MemoryRow
                      key={memory.id}
                      memory={memory}
                      editing={editingId === memory.id}
                      editValue={editValue}
                      saving={updateMutation.isPending}
                      onEditStart={() => startEdit(memory)}
                      onEditChange={setEditValue}
                      onEditCancel={cancelEdit}
                      onEditSave={saveEdit}
                      onDelete={() => setDeleteTarget(memory)}
                    />
                  ))}
                  <Pagination
                    page={page}
                    pageSize={listQuery.data?.page_size ?? MEMORIES_PAGE_SIZE}
                    total={total}
                    onPageChange={setPage}
                    className="pt-2"
                  />
                </>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null);
        }}
        title="Delete memory?"
        description={
          deleteTarget
            ? "NEXUS will no longer use this fact in future answers. This cannot be undone."
            : undefined
        }
        confirmLabel="Delete"
        destructive
        loading={deleteMutation.isPending}
        onConfirm={confirmDelete}
      />
    </>
  );
}
