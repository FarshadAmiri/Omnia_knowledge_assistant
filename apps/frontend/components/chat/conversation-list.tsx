"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { EyeOff, MoreHorizontal, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useConversations, useDeleteConversation, useUpdateConversation } from "@/hooks/use-conversations";
import type { Conversation } from "@/types/api";
import { cn, timeAgo, truncate } from "@/lib/utils";

function ConversationItem({
  conversation,
  active,
  onRename,
  onDelete,
}: {
  conversation: Conversation;
  active: boolean;
  onRename: (c: Conversation) => void;
  onDelete: (c: Conversation) => void;
}) {
  return (
    <div
      className={cn(
        "group relative flex items-center rounded-lg px-3 py-2.5 transition-colors",
        active
          ? "bg-gradient-to-r from-indigo-500/15 to-violet-500/10 ring-1 ring-inset ring-indigo-500/25"
          : "hover:bg-accent",
      )}
    >
      <Link href={`/chat/${conversation.id}`} className="min-w-0 flex-1">
        <p className={cn("truncate text-sm font-medium", active && "text-foreground")}>
          {conversation.title || "Untitled conversation"}
        </p>
        <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          {conversation.incognito && (
            <span
              className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400"
              title="Incognito — nothing is learned from this chat"
            >
              <EyeOff className="h-3 w-3" />
            </span>
          )}
          {conversation.assistant_name && (
            <span className="max-w-[110px] truncate text-indigo-500 dark:text-indigo-400">
              {conversation.assistant_name}
            </span>
          )}
          <span>{conversation.message_count} msg</span>
          <span>·</span>
          <span>
            {conversation.last_message_at
              ? timeAgo(conversation.last_message_at)
              : timeAgo(conversation.created_at)}
          </span>
        </p>
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
            aria-label="Conversation actions"
          >
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-40">
          <DropdownMenuItem onSelect={() => onRename(conversation)}>
            <Pencil className="h-4 w-4" />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem destructive onSelect={() => onDelete(conversation)}>
            <Trash2 className="h-4 w-4" />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function ConversationList({ className }: { className?: string }) {
  const router = useRouter();
  const params = useParams<{ conversationId: string }>();
  const activeId = typeof params?.conversationId === "string" ? params.conversationId : undefined;

  const [query, setQuery] = useState("");
  const [renameTarget, setRenameTarget] = useState<Conversation | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Conversation | null>(null);

  const conversationsQuery = useConversations();
  const updateMutation = useUpdateConversation();
  const deleteMutation = useDeleteConversation();

  const filtered = useMemo(() => {
    const items = conversationsQuery.data ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (c) => c.title.toLowerCase().includes(q) || (c.assistant_name ?? "").toLowerCase().includes(q),
    );
  }, [conversationsQuery.data, query]);

  return (
    <div className={cn("flex h-full min-h-0 flex-col", className)}>
      <div className="space-y-2.5 border-b border-border p-3">
        <Button variant="gradient" className="w-full" onClick={() => router.push("/chat?new=1")}>
          <Plus className="h-4 w-4" />
          New chat
        </Button>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search conversations"
            className="h-8 pl-8 text-xs"
          />
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-1 p-2">
          {conversationsQuery.isPending &&
            Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-full rounded-lg" />
            ))}
          {conversationsQuery.isError && (
            <ErrorState error={conversationsQuery.error} onRetry={() => void conversationsQuery.refetch()} />
          )}
          {!conversationsQuery.isPending && !conversationsQuery.isError && filtered.length === 0 && (
            <div className="px-2 py-6">
              <EmptyState
                icon={Search}
                title={query ? "No matches" : "No conversations yet"}
                description={
                  query
                    ? "Try a different search term."
                    : "Start your first conversation — ask anything about your knowledge bases."
                }
                className="border-none bg-transparent py-6"
              />
            </div>
          )}
          {filtered.map((c) => (
            <ConversationItem
              key={c.id}
              conversation={c}
              active={c.id === activeId}
              onRename={(target) => {
                setRenameTarget(target);
                setRenameValue(target.title);
              }}
              onDelete={setDeleteTarget}
            />
          ))}
        </div>
      </ScrollArea>

      <Dialog open={renameTarget !== null} onOpenChange={(open) => !open && setRenameTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Rename conversation</DialogTitle>
          </DialogHeader>
          <Input value={renameValue} onChange={(e) => setRenameValue(e.target.value)} autoFocus />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameTarget(null)}>
              Cancel
            </Button>
            <Button
              disabled={!renameValue.trim() || updateMutation.isPending}
              onClick={() => {
                if (!renameTarget) return;
                void updateMutation
                  .mutateAsync({
                    conversationId: renameTarget.id,
                    data: { title: renameValue.trim() },
                  })
                  .then(() => setRenameTarget(null));
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title="Delete conversation?"
        description={
          deleteTarget
            ? `“${truncate(deleteTarget.title, 60)}” and all of its messages will be permanently removed.`
            : undefined
        }
        confirmLabel="Delete"
        destructive
        loading={deleteMutation.isPending}
        onConfirm={() => {
          if (!deleteTarget) return;
          const wasActive = deleteTarget.id === activeId;
          void deleteMutation.mutateAsync(deleteTarget.id).then(() => {
            setDeleteTarget(null);
            if (wasActive) router.push("/chat");
          });
        }}
      />
    </div>
  );
}
