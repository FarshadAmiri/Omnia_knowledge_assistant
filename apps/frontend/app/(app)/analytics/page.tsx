"use client";

import { Coins, Database, MessagesSquare, Workflow } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { ErrorState } from "@/components/error-state";
import { EmptyState } from "@/components/empty-state";
import {
  DailyUsageAreaChart,
  ExecutionsByStatusBarChart,
  TopKbBarChart,
} from "@/components/usage-charts";
import { useAnalyticsOverview, useAnalyticsUsage } from "@/hooks/use-analytics";
import { formatNumber } from "@/lib/utils";

const STATUS_ORDER = ["completed", "running", "queued", "failed", "cancelled"];

export default function AnalyticsPage() {
  const overviewQuery = useAnalyticsOverview();
  const usageQuery = useAnalyticsUsage(30);

  const overview = overviewQuery.data;
  const usage = usageQuery.data ?? [];

  const statusData = STATUS_ORDER.map((status) => ({
    status,
    count: overview?.executions_by_status[status] ?? 0,
  }));
  const topKbs = (overview?.top_knowledge_bases ?? []).map((kb) => ({
    name: kb.name,
    queries: kb.queries,
  }));

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <PageHeader
        title="Analytics"
        description="Usage trends and per-knowledge-base query volume over the last 30 days."
      />

      {overviewQuery.isError && (
        <ErrorState
          error={overviewQuery.error}
          onRetry={() => void overviewQuery.refetch()}
          title="Could not load analytics"
        />
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <StatCard
          label="Knowledge bases"
          value={overview ? formatNumber(overview.knowledge_bases) : null}
          icon={Database}
          accent="indigo"
          loading={overviewQuery.isPending}
        />
        <StatCard
          label="Conversations"
          value={overview ? formatNumber(overview.conversations) : null}
          icon={MessagesSquare}
          accent="sky"
          loading={overviewQuery.isPending}
        />
        <StatCard
          label="Executions"
          value={overview ? formatNumber(overview.executions) : null}
          icon={Workflow}
          accent="emerald"
          loading={overviewQuery.isPending}
        />
        <StatCard
          label="Tokens (30d)"
          value={overview ? formatNumber(overview.total_tokens_30d) : null}
          icon={Coins}
          accent="amber"
          loading={overviewQuery.isPending}
        />
        <StatCard
          label="Documents"
          value={overview ? formatNumber(overview.documents) : null}
          icon={Database}
          accent="violet"
          loading={overviewQuery.isPending}
        />
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Daily usage</CardTitle>
            <CardDescription>Executions and tokens per day (last 30 days)</CardDescription>
          </CardHeader>
          <CardContent>
            {usageQuery.isPending ? (
              <Skeleton className="h-[260px] w-full rounded-lg" />
            ) : usage.length > 0 ? (
              <DailyUsageAreaChart data={usage} height={260} />
            ) : (
              <EmptyState
                icon={Workflow}
                title="No usage data"
                description="Chart appears once executions start running."
                className="py-10"
              />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Executions by status</CardTitle>
            <CardDescription>Distribution across all runs</CardDescription>
          </CardHeader>
          <CardContent>
            {overviewQuery.isPending ? (
              <Skeleton className="h-[260px] w-full rounded-lg" />
            ) : overview && overview.executions > 0 ? (
              <ExecutionsByStatusBarChart data={statusData} height={260} />
            ) : (
              <p className="py-14 text-center text-sm text-muted-foreground">No executions yet.</p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Queries per knowledge base</CardTitle>
            <CardDescription>Where retrieval demand concentrates</CardDescription>
          </CardHeader>
          <CardContent>
            {overviewQuery.isPending ? (
              <Skeleton className="h-[260px] w-full rounded-lg" />
            ) : topKbs.length > 0 ? (
              <TopKbBarChart data={topKbs} height={260} />
            ) : (
              <p className="py-14 text-center text-sm text-muted-foreground">
                No knowledge bases have been queried yet.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Top knowledge bases</CardTitle>
            <CardDescription>Detailed breakdown</CardDescription>
          </CardHeader>
          <CardContent>
            {overviewQuery.isPending ? (
              <div className="space-y-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Skeleton key={i} className="h-9 w-full" />
                ))}
              </div>
            ) : (overview?.top_knowledge_bases ?? []).length === 0 ? (
              <p className="py-14 text-center text-sm text-muted-foreground">No data yet.</p>
            ) : (
              <div className="overflow-hidden rounded-lg border border-border">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border bg-muted/50">
                      <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        Knowledge base
                      </th>
                      <th className="px-3 py-2 text-right text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        Queries
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview?.top_knowledge_bases.map((kb) => (
                      <tr key={kb.knowledge_base_id} className="border-b border-border last:border-0">
                        <td className="max-w-[260px] truncate px-3 py-2 font-medium">{kb.name}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                          {formatNumber(kb.queries)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {overview && overview.top_knowledge_bases.length > 0 && (
              <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
                <Badge variant="muted">Tip</Badge>
                Queries count executions that retrieved from each KB.
              </p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
