"use client";

import { useMemo, useState } from "react";
import { Bot, Database, Pencil, Plus, Search, Trash2, Wrench } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { AssistantDialog } from "@/components/assistants/assistant-dialog";
import { VisibilityBadge } from "@/components/status-badge";
import { useAssistants, useDeleteAssistant } from "@/hooks/use-assistants";
import { useActiveOrg } from "@/stores/auth";
import type { Assistant } from "@/types/api";
import { timeAgo, truncate } from "@/lib/utils";

export default function AssistantsPage() {
  const activeOrg = useActiveOrg();
  const assistantsQuery = useAssistants(activeOrg?.id);
  const deleteMutation = useDeleteAssistant();

  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Assistant | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Assistant | null>(null);

  const assistants = assistantsQuery.data ?? [];
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return assistants;
    return assistants.filter(
      (a) => a.name.toLowerCase().includes(q) || (a.description ?? "").toLowerCase().includes(q),
    );
  }, [assistants, search]);

  function handleDelete() {
    if (!deleteTarget) return;
    void deleteMutation
      .mutateAsync(deleteTarget.id)
      .then(() => {
        toast.success("Assistant deleted", { description: deleteTarget.name });
        setDeleteTarget(null);
      })
      .catch(() => undefined);
  }

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <PageHeader
        title="Assistants"
        description="Reusable personas: a system prompt, knowledge bases, and tools bundled together."
        actions={
          <Button
            variant="gradient"
            onClick={() => setCreateOpen(true)}
            disabled={!activeOrg}
          >
            <Plus className="h-4 w-4" />
            New assistant
          </Button>
        }
      />

      <div className="relative mb-5 max-w-sm">
        <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search assistants"
          className="pl-8"
        />
      </div>

      {assistantsQuery.isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-48 w-full rounded-xl" />
          ))}
        </div>
      ) : assistantsQuery.isError ? (
        <ErrorState error={assistantsQuery.error} onRetry={() => void assistantsQuery.refetch()} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Bot}
          title={search ? "No matches" : "No assistants yet"}
          description={
            search
              ? "Try a different search term."
              : "Create an assistant to give your chats a persistent persona, knowledge scope, and toolset."
          }
          action={
            !search ? (
              <Button variant="gradient" onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" />
                New assistant
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((assistant) => {
            const canManage = assistant.my_permissions.includes("manage");
            return (
              <Card key={assistant.id} className="flex h-full flex-col">
                <CardContent className="flex h-full flex-col gap-3 p-5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500/15 to-violet-500/15 ring-1 ring-inset ring-indigo-500/25">
                        <Bot className="h-5 w-5 text-indigo-500 dark:text-indigo-400" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="truncate font-semibold">{assistant.name}</h3>
                        <div className="mt-0.5 flex items-center gap-1.5">
                          <VisibilityBadge visibility={assistant.visibility} />
                          {assistant.status === "disabled" && <Badge variant="warning">disabled</Badge>}
                        </div>
                      </div>
                    </div>
                    {canManage && (
                      <div className="flex shrink-0 gap-1">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Edit ${assistant.name}`}
                          onClick={() => setEditTarget(assistant)}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Delete ${assistant.name}`}
                          onClick={() => setDeleteTarget(assistant)}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-destructive" />
                        </Button>
                      </div>
                    )}
                  </div>
                  <p className="line-clamp-2 min-h-[2.4em] text-sm text-muted-foreground">
                    {assistant.description ?? "No description"}
                  </p>
                  {assistant.system_prompt && (
                    <p className="line-clamp-2 rounded-lg bg-muted/40 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-muted-foreground">
                      {truncate(assistant.system_prompt, 140)}
                    </p>
                  )}
                  <div className="mt-auto flex items-center gap-4 border-t border-border pt-3 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1.5">
                      <Database className="h-3.5 w-3.5" />
                      {assistant.knowledge_base_ids.length} KB
                    </span>
                    <span className="flex items-center gap-1.5">
                      <Wrench className="h-3.5 w-3.5" />
                      {assistant.tools.filter((t) => t.enabled).length} tools
                    </span>
                    <span className="ml-auto">{timeAgo(assistant.updated_at)}</span>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <AssistantDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        assistant={null}
      />
      <AssistantDialog
        key={editTarget?.id ?? "edit-none"}
        open={editTarget !== null}
        onOpenChange={(open) => !open && setEditTarget(null)}
        assistant={editTarget}
      />
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title="Delete assistant?"
        description={`“${deleteTarget?.name ?? ""}” will stop being available in chats.`}
        confirmLabel="Delete"
        destructive
        loading={deleteMutation.isPending}
        onConfirm={handleDelete}
      />
    </div>
  );
}
