"use client";

import { useState } from "react";
import Link from "next/link";
import { BookMarked, FileText, Layers, Plus, Search, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { KbCreateDialog } from "@/components/knowledge/kb-create-dialog";
import { VisibilityBadge } from "@/components/status-badge";
import { useKnowledgeBases } from "@/hooks/use-knowledge-bases";
import { formatNumber, timeAgo } from "@/lib/utils";

export default function KnowledgeBasesPage() {
  const kbQuery = useKnowledgeBases();
  const [createOpen, setCreateOpen] = useState(false);
  const [search, setSearch] = useState("");

  const kbs = kbQuery.data ?? [];
  const filtered = search.trim()
    ? kbs.filter(
        (kb) =>
          kb.name.toLowerCase().includes(search.trim().toLowerCase()) ||
          (kb.description ?? "").toLowerCase().includes(search.trim().toLowerCase()),
      )
    : kbs;

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <PageHeader
        title="Knowledge Bases"
        description="Collections of documents that ground assistant answers with citations."
        actions={
          <Button variant="gradient" onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" />
            New knowledge base
          </Button>
        }
      />

      <div className="relative mb-5 max-w-sm">
        <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search knowledge bases"
          className="pl-8"
        />
      </div>

      {kbQuery.isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-44 w-full rounded-xl" />
          ))}
        </div>
      ) : kbQuery.isError ? (
        <ErrorState error={kbQuery.error} onRetry={() => void kbQuery.refetch()} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={BookMarked}
          title={search ? "No matches" : "No knowledge bases yet"}
          description={
            search
              ? "Try a different search term."
              : "Create your first knowledge base and upload documents to ground assistant answers."
          }
          action={
            !search ? (
              <Button variant="gradient" onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" />
                New knowledge base
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((kb) => {
            const canManage = kb.my_permissions.includes("manage");
            return (
              <Link key={kb.id} href={`/knowledge/${kb.id}`} className="group">
                <Card className="h-full transition-all group-hover:border-indigo-500/40 group-hover:shadow-md">
                  <CardContent className="flex h-full flex-col gap-3 p-5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500/15 to-violet-500/15 ring-1 ring-inset ring-indigo-500/25">
                        <BookMarked className="h-5 w-5 text-indigo-500 dark:text-indigo-400" />
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <VisibilityBadge visibility={kb.visibility} />
                        {canManage && (
                          <Badge variant="muted" title="You can manage this knowledge base">
                            <Settings2 className="h-3 w-3" />
                          </Badge>
                        )}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <h3 className="truncate font-semibold group-hover:text-indigo-500 dark:group-hover:text-indigo-400">
                        {kb.name}
                      </h3>
                      <p className="mt-0.5 line-clamp-2 min-h-[2.2em] text-sm text-muted-foreground">
                        {kb.description ?? "No description"}
                      </p>
                    </div>
                    <div className="mt-auto flex items-center gap-4 border-t border-border pt-3 text-xs text-muted-foreground">
                      <span className="flex items-center gap-1.5">
                        <FileText className="h-3.5 w-3.5" />
                        {formatNumber(kb.document_count)} docs
                      </span>
                      <span className="flex items-center gap-1.5">
                        <Layers className="h-3.5 w-3.5" />
                        {formatNumber(kb.total_chunks)} chunks
                      </span>
                      <span className="ml-auto">{timeAgo(kb.updated_at)}</span>
                    </div>
                  </CardContent>
                </Card>
              </Link>
            );
          })}
        </div>
      )}

      <KbCreateDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}
