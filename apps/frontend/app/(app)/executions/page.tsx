"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Workflow } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Pagination } from "@/components/pagination";
import { ExecutionDetailSheet } from "@/components/executions/execution-detail-sheet";
import { ExecutionStatusBadge } from "@/components/status-badge";
import { useExecutions } from "@/hooks/use-executions";
import { PAGE_SIZE } from "@/lib/constants";
import { formatDateTime, formatDuration, formatNumber, shortId } from "@/lib/utils";

const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "all", label: "All statuses" },
  { value: "queued", label: "Queued" },
  { value: "running", label: "Running" },
  { value: "completed", label: "Completed" },
  { value: "failed", label: "Failed" },
  { value: "cancelled", label: "Cancelled" },
];

function durationFrom(execution: {
  started_at: string | null;
  completed_at: string | null;
}): number | null {
  if (!execution.started_at) return null;
  const end = execution.completed_at ?? new Date().toISOString();
  return new Date(end).getTime() - new Date(execution.started_at).getTime();
}

export default function ExecutionsPage() {
  return (
    <Suspense fallback={<ExecutionsFallback />}>
      <ExecutionsContent />
    </Suspense>
  );
}

function ExecutionsFallback() {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <div className="mb-4 space-y-2">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-4 w-72" />
      </div>
      <div className="space-y-2">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-12 w-full rounded-lg" />
        ))}
      </div>
    </div>
  );
}

function ExecutionsContent() {
  const searchParams = useSearchParams();
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  // Allow deep-linking from the dashboard: /executions?execution={id}
  useEffect(() => {
    const id = searchParams.get("execution");
    if (id) {
      setSelectedId(id);
      setSheetOpen(true);
    }
  }, [searchParams]);

  const filters = useMemo(
    () => ({
      page,
      page_size: PAGE_SIZE,
      status: status !== "all" ? status : undefined,
    }),
    [page, status],
  );
  const executionsQuery = useExecutions(filters);

  const executions = executionsQuery.data?.items ?? [];

  function openDetail(id: string) {
    setSelectedId(id);
    setSheetOpen(true);
  }

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <PageHeader
        title="Executions"
        description="Every agent run with its configuration snapshot, event timeline, and sources."
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select
          value={status}
          onValueChange={(v) => {
            setStatus(v);
            setPage(1);
          }}
        >
          <SelectTrigger className="h-9 w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void executionsQuery.refetch()}
          disabled={executionsQuery.isFetching}
        >
          Refresh
        </Button>
        <span className="ml-auto text-sm text-muted-foreground tabular-nums">
          {executionsQuery.data ? `${executionsQuery.data.total} total` : ""}
        </span>
      </div>

      {executionsQuery.isPending ? (
        <div className="space-y-2">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full rounded-lg" />
          ))}
        </div>
      ) : executionsQuery.isError ? (
        <ErrorState error={executionsQuery.error} onRetry={() => void executionsQuery.refetch()} />
      ) : executions.length === 0 ? (
        <EmptyState
          icon={Workflow}
          title={status === "all" ? "No executions yet" : "No matching executions"}
          description={
            status === "all"
              ? "Run a chat query and each agent execution will appear here with a complete trace."
              : "Try a different status filter."
          }
        />
      ) : (
        <>
          <div className="rounded-xl border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Execution</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden sm:table-cell">Started</TableHead>
                  <TableHead className="hidden md:table-cell">Duration</TableHead>
                  <TableHead className="hidden lg:table-cell">Tokens</TableHead>
                  <TableHead className="hidden xl:table-cell">Created</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {executions.map((execution) => (
                  <TableRow
                    key={execution.id}
                    className="cursor-pointer"
                    onClick={() => openDetail(execution.id)}
                  >
                    <TableCell>
                      <span className="font-mono text-xs font-medium text-indigo-500 dark:text-indigo-400">
                        {shortId(execution.id)}
                      </span>
                      {execution.error_message && (
                        <p className="mt-0.5 max-w-[280px] truncate text-xs text-destructive" title={execution.error_message}>
                          {execution.error_message}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>
                      <ExecutionStatusBadge status={execution.status} />
                    </TableCell>
                    <TableCell className="hidden text-sm text-muted-foreground sm:table-cell">
                      {execution.started_at ? formatDateTime(execution.started_at) : "—"}
                    </TableCell>
                    <TableCell className="hidden text-sm tabular-nums text-muted-foreground md:table-cell">
                      {formatDuration(durationFrom(execution))}
                    </TableCell>
                    <TableCell className="hidden text-sm tabular-nums text-muted-foreground lg:table-cell">
                      {execution.token_usage ? formatNumber(execution.token_usage.total_tokens) : "—"}
                    </TableCell>
                    <TableCell className="hidden text-sm text-muted-foreground xl:table-cell">
                      {formatDateTime(execution.created_at)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pagination
            page={page}
            pageSize={PAGE_SIZE}
            total={executionsQuery.data?.total ?? 0}
            onPageChange={setPage}
            className="mt-3"
          />
        </>
      )}

      <ExecutionDetailSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        executionId={selectedId}
      />
    </div>
  );
}
