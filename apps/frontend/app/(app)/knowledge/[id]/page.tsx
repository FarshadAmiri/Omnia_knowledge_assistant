"use client";

import { useMemo } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, BookMarked, Layers } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ErrorState } from "@/components/error-state";
import { DocumentTable } from "@/components/knowledge/document-table";
import { PermissionsPanel } from "@/components/knowledge/permissions-panel";
import { KbSettingsTab } from "@/components/knowledge/kb-settings-tab";
import { VisibilityBadge } from "@/components/status-badge";
import { useKnowledgeBase } from "@/hooks/use-knowledge-bases";
import { formatNumber } from "@/lib/utils";

export default function KnowledgeBaseDetailPage() {
  const params = useParams<{ id: string }>();
  const kbId = params.id;
  const kbQuery = useKnowledgeBase(kbId);

  const canManage = useMemo(
    () => kbQuery.data?.my_permissions.includes("manage") ?? false,
    [kbQuery.data],
  );
  const canUpload = useMemo(
    () => kbQuery.data?.my_permissions.includes("upload") ?? false,
    [kbQuery.data],
  );

  if (kbQuery.isPending) {
    return (
      <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <Skeleton className="mb-4 h-5 w-32" />
        <Skeleton className="mb-6 h-8 w-64" />
        <Skeleton className="h-10 w-64 rounded-lg" />
        <div className="mt-6 space-y-3">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  if (kbQuery.isError || !kbQuery.data) {
    return (
      <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <ErrorState
          error={kbQuery.error}
          onRetry={() => void kbQuery.refetch()}
          title="Could not load knowledge base"
        />
      </div>
    );
  }

  const kb = kbQuery.data;

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <Button asChild variant="ghost" size="sm" className="-ml-2 mb-3 text-muted-foreground">
        <Link href="/knowledge">
          <ArrowLeft className="h-3.5 w-3.5" />
          Knowledge bases
        </Link>
      </Button>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <h1 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500/15 to-violet-500/15 ring-1 ring-inset ring-indigo-500/25">
              <BookMarked className="h-4 w-4 text-indigo-500 dark:text-indigo-400" />
            </span>
            <span className="truncate">{kb.name}</span>
          </h1>
          {kb.description && (
            <p className="max-w-2xl text-sm text-muted-foreground">{kb.description}</p>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <VisibilityBadge visibility={kb.visibility} />
            <Badge variant="muted" className="gap-1">
              <Layers className="h-3 w-3" />
              {formatNumber(kb.document_count)} docs · {formatNumber(kb.total_chunks)} chunks
            </Badge>
            {kb.embedding_profile && (
              <Badge variant="outline">
                {kb.embedding_profile.model} · {kb.embedding_profile.dimensions}d
              </Badge>
            )}
          </div>
        </div>
      </div>

      <Tabs defaultValue="documents">
        <TabsList>
          <TabsTrigger value="documents">Documents</TabsTrigger>
          <TabsTrigger value="permissions">Permissions</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>
        <TabsContent value="documents">
          <DocumentTable kbId={kb.id} kbName={kb.name} canUpload={canUpload} />
        </TabsContent>
        <TabsContent value="permissions">
          <PermissionsPanel kbId={kb.id} tenantId={kb.tenant_id} canManage={canManage} />
        </TabsContent>
        <TabsContent value="settings">
          <KbSettingsTab kb={kb} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
