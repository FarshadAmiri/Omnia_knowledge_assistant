import { Badge } from "@/components/ui/badge";
import type { DocumentStatus, ExecutionStatus, IngestionJobStatus } from "@/types/api";
import { titleCase } from "@/lib/utils";

const EXECUTION_STATUS_VARIANT: Record<ExecutionStatus, React.ComponentProps<typeof Badge>["variant"]> = {
  queued: "muted",
  running: "info",
  waiting_input: "violet",
  completed: "success",
  failed: "danger",
  cancelled: "warning",
};

export function ExecutionStatusBadge({ status }: { status: ExecutionStatus }) {
  return (
    <Badge variant={EXECUTION_STATUS_VARIANT[status] ?? "muted"} className="capitalize">
      {(status === "running" || status === "waiting_input") && (
        <span className="mr-0.5 inline-block h-1.5 w-1.5 animate-pulse-dot rounded-full bg-current" />
      )}
      {status === "waiting_input" ? "Waiting for input" : titleCase(status)}
    </Badge>
  );
}

const DOC_STATUS_VARIANT: Record<DocumentStatus, React.ComponentProps<typeof Badge>["variant"]> = {
  pending: "muted",
  processing: "info",
  indexed: "success",
  failed: "danger",
};

export function DocumentStatusBadge({ status }: { status: DocumentStatus }) {
  return (
    <Badge variant={DOC_STATUS_VARIANT[status] ?? "muted"} className="capitalize">
      {status === "processing" && (
        <span className="mr-0.5 inline-block h-1.5 w-1.5 animate-pulse-dot rounded-full bg-current" />
      )}
      {titleCase(status)}
    </Badge>
  );
}

export function JobStatusBadge({ status, progress }: { status: IngestionJobStatus; progress?: number }) {
  const variant: React.ComponentProps<typeof Badge>["variant"] =
    status === "completed" ? "success" : status === "failed" ? "danger" : "info";
  return (
    <Badge variant={variant} className="capitalize">
      {titleCase(status)}
      {typeof progress === "number" && status !== "completed" && status !== "failed"
        ? ` ${Math.round(progress)}%`
        : ""}
    </Badge>
  );
}

export function VisibilityBadge({ visibility }: { visibility: "private" | "organization" }) {
  return (
    <Badge variant={visibility === "organization" ? "indigo" : "muted"} className="capitalize">
      {visibility}
    </Badge>
  );
}

export function RoleBadge({ role }: { role: string }) {
  const variant: React.ComponentProps<typeof Badge>["variant"] =
    role === "platform_admin" || role === "org_admin" ? "violet" : "muted";
  return (
    <Badge variant={variant} className="capitalize">
      {role.replace("_", " ")}
    </Badge>
  );
}
