"use client";

import Link from "next/link";
import {
  ArrowUpRight,
  BookMarked,
  Coins,
  Database,
  MessagesSquare,
  Workflow,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { ErrorState } from "@/components/error-state";
import { EmptyState } from "@/components/empty-state";
import { DailyUsageAreaChart, ExecutionsByStatusBarChart } from "@/components/usage-charts";
import { ExecutionStatusBadge } from "@/components/status-badge";
import { useAnalyticsOverview } from "@/hooks/use-analytics";
import { useExecutions } from "@/hooks/use-executions";
import type { ExecutionStatus } from "@/types/api";
import { formatNumber, timeAgo } from "@/lib/utils";

const STATUS_ORDER: ExecutionStatus[] = ["completed", "running", "queued", "failed", "cancelled"];

export default function DashboardPage() {
  const overviewQuery = useAnalyticsOverview();
  const recentQuery = useExecutions({ page: 1, page_size: 8 });

  const overview = overviewQuery.data;
  const recent = recentQuery.data?.items ?? [];

  const statusData = STATUS_ORDER.map((status) => ({
    status,
    count: overview?.executions_by_status[status] ?? 0,
  })).filter((d) => d.count > 0);

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <PageHeader
        title="Dashboard"
        description="Workspace health, usage trends, and the latest agent runs."
      />

      {overviewQuery.isError && (
        <ErrorState
          error={overviewQuery.error}
          onRetry={() => void overviewQuery.refetch()}
          title="Could not load analytics"
        />
      )}

      {/* Stat cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <StatCard
          label="Knowledge bases"
          value={overview ? formatNumber(overview.knowledge_bases) : null}
          icon={BookMarked}
          accent="indigo"
          loading={overviewQuery.isPending}
        />
        <StatCard
          label="Documents"
          value={overview ? formatNumber(overview.documents) : null}
          icon={Database}
          accent="violet"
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
      </div>

      {/* Charts row */}
      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base">Usage — last 30 days</CardTitle>
            <CardDescription>Executions and token consumption per day</CardDescription>
          </CardHeader>
          <CardContent>
            {overviewQuery.isPending ? (
              <Skeleton className="h-[240px] w-full rounded-lg" />
            ) : overview && overview.daily_usage.length > 0 ? (
              <DailyUsageAreaChart data={overview.daily_usage} />
            ) : (
              <EmptyState
                icon={Workflow}
                title="No usage yet"
                description="Run your first chat query to see activity here."
                className="py-8"
              />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Executions by status</CardTitle>
            <CardDescription>How runs are landing</CardDescription>
          </CardHeader>
          <CardContent>
            {overviewQuery.isPending ? (
              <Skeleton className="h-[200px] w-full rounded-lg" />
            ) : statusData.length > 0 ? (
              <ExecutionsByStatusBarChart data={statusData} />
            ) : (
              <p className="py-10 text-center text-sm text-muted-foreground">No executions yet.</p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Bottom row */}
      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Top knowledge bases</CardTitle>
            <CardDescription>Most queried sources</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {overviewQuery.isPending ? (
              <div className="space-y-3">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-8 w-full" />
                ))}
              </div>
            ) : overview && overview.top_knowledge_bases.length > 0 ? (
              overview.top_knowledge_bases.map((kb, i) => {
                const max = overview.top_knowledge_bases[0]?.queries ?? 1;
                return (
                  <Link
                    key={kb.knowledge_base_id}
                    href={`/knowledge/${kb.knowledge_base_id}`}
                    className="group block"
                  >
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2 text-sm font-medium group-hover:text-indigo-500">
                        <span className="text-xs tabular-nums text-muted-foreground">#{i + 1}</span>
                        <span className="truncate">{kb.name}</span>
                      </span>
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                        {formatNumber(kb.queries)} queries
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-500"
                        style={{ width: `${Math.max(4, (kb.queries / max) * 100)}%` }}
                      />
                    </div>
                  </Link>
                );
              })
            ) : (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No knowledge bases queried yet.
              </p>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div className="space-y-1.5">
              <CardTitle className="text-base">Recent executions</CardTitle>
              <CardDescription>The latest agent runs across your conversations</CardDescription>
            </div>
            <Button asChild variant="outline" size="sm">
              <Link href="/executions">
                View all
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            {recentQuery.isPending ? (
              <div className="space-y-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            ) : recent.length === 0 ? (
              <EmptyState
                icon={Workflow}
                title="No executions yet"
                description="Ask something in Chat and every run shows up here with a full trace."
                className="py-8"
              />
            ) : (
              <ul className="divide-y divide-border">
                {recent.map((execution) => (
                  <li key={execution.id}>
                    <Link
                      href={`/executions?execution=${execution.id}`}
                      className="flex items-center gap-3 py-2.5 transition-colors hover:text-indigo-500"
                    >
                      <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
                        {execution.id.slice(0, 8)}…
                      </span>
                      <Badge variant="muted" className="hidden sm:inline-flex tabular-nums">
                        {execution.token_usage
                          ? `${formatNumber(execution.token_usage.total_tokens)} tok`
                          : "—"}
                      </Badge>
                      <span className="hidden shrink-0 text-xs text-muted-foreground md:block">
                        {timeAgo(execution.created_at)}
                      </span>
                      <ExecutionStatusBadge status={execution.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
