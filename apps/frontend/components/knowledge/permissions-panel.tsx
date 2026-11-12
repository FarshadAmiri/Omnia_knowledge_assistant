"use client";

import { useState } from "react";
import { ShieldPlus, Trash2, UsersRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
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
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/error-state";
import { EmptyState } from "@/components/empty-state";
import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  useGrantPermission,
  useKbPermissions,
  useRevokePermission,
} from "@/hooks/use-knowledge-bases";
import { useOrgMembers, useTeams } from "@/hooks/use-organizations";
import type { KbPermission } from "@/types/api";
import { timeAgo, truncate } from "@/lib/utils";
import { getErrorMessage } from "@/lib/api";

const PERMISSION_OPTIONS = ["read", "upload", "manage"];

type PermissionsPanelProps = {
  kbId: string;
  tenantId: string;
  canManage: boolean;
};

export function PermissionsPanel({ kbId, tenantId, canManage }: PermissionsPanelProps) {
  const permissionsQuery = useKbPermissions(kbId);
  const membersQuery = useOrgMembers(tenantId);
  const teamsQuery = useTeams(tenantId);
  const grantMutation = useGrantPermission(kbId);
  const revokeMutation = useRevokePermission(kbId);

  const [principalType, setPrincipalType] = useState<"user" | "team">("user");
  const [principalId, setPrincipalId] = useState<string>("");
  const [permission, setPermission] = useState<string>("read");
  const [revokeTarget, setRevokeTarget] = useState<KbPermission | null>(null);

  const options =
    principalType === "user"
      ? (membersQuery.data ?? []).map((m) => ({
          id: m.user.id,
          label: `${m.user.full_name || m.user.email} (${m.role.replace("_", " ")})`,
          email: m.user.email,
        }))
      : (teamsQuery.data ?? []).map((t) => ({
          id: t.id,
          label: t.name,
          email: "",
        }));

  async function handleGrant() {
    if (!principalId) return;
    try {
      await grantMutation.mutateAsync({ principal_type: principalType, principal_id: principalId, permission });
      toast.success("Access granted");
      setPrincipalId("");
    } catch (error) {
      toast.error("Grant failed", { description: getErrorMessage(error) });
    }
  }

  return (
    <div className="space-y-5">
      {canManage && (
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="mb-3 flex items-center gap-2">
            <ShieldPlus className="h-4 w-4 text-indigo-500" />
            <h3 className="text-sm font-semibold">Grant access</h3>
          </div>
          <div className="grid gap-3 sm:grid-cols-[1fr_1.6fr_1fr_auto] sm:items-end">
            <div className="space-y-1.5">
              <Label className="text-xs">Type</Label>
              <Select
                value={principalType}
                onValueChange={(v) => {
                  setPrincipalType(v as "user" | "team");
                  setPrincipalId("");
                }}
              >
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="user">User</SelectItem>
                  <SelectItem value="team">Team</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">
                {principalType === "user" ? "Member" : "Team"}
              </Label>
              <Select value={principalId} onValueChange={setPrincipalId}>
                <SelectTrigger className="h-9">
                  <SelectValue placeholder="Select…" />
                </SelectTrigger>
                <SelectContent>
                  {options.map((opt) => (
                    <SelectItem key={opt.id} value={opt.id}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {principalType === "user" && (membersQuery.data ?? []).length === 0 && !membersQuery.isPending && (
                <p className="text-[11px] text-muted-foreground">
                  No members found — add people to the organization first.
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Permission</Label>
              <Select value={permission} onValueChange={setPermission}>
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PERMISSION_OPTIONS.map((p) => (
                    <SelectItem key={p} value={p} className="capitalize">
                      {p}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              variant="gradient"
              onClick={() => void handleGrant()}
              disabled={!principalId || grantMutation.isPending}
            >
              Grant
            </Button>
          </div>
        </div>
      )}

      <div className="space-y-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <UsersRound className="h-4 w-4 text-muted-foreground" />
          Active grants
        </h3>
        {permissionsQuery.isPending ? (
          <div className="space-y-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-10 w-full rounded-lg" />
            ))}
          </div>
        ) : permissionsQuery.isError ? (
          <ErrorState error={permissionsQuery.error} onRetry={() => void permissionsQuery.refetch()} />
        ) : (permissionsQuery.data ?? []).length === 0 ? (
          <EmptyState
            icon={ShieldPlus}
            title="No explicit grants"
            description="This knowledge base is only accessible to its owner."
            className="py-8"
          />
        ) : (
          <div className="rounded-xl border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Principal</TableHead>
                  <TableHead className="hidden sm:table-cell">Type</TableHead>
                  <TableHead>Permission</TableHead>
                  <TableHead className="hidden md:table-cell">Granted</TableHead>
                  {canManage && <TableHead className="w-10" />}
                </TableRow>
              </TableHeader>
              <TableBody>
                {(permissionsQuery.data ?? []).map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="max-w-[240px] truncate font-medium">
                      {p.principal_name}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <Badge variant="muted" className="capitalize">
                        {p.principal_type}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Badge variant="indigo" className="capitalize">
                        {p.permission}
                      </Badge>
                    </TableCell>
                    <TableCell className="hidden text-sm text-muted-foreground md:table-cell">
                      {timeAgo(p.created_at)}
                    </TableCell>
                    {canManage && (
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Revoke access for ${p.principal_name}`}
                          onClick={() => setRevokeTarget(p)}
                        >
                          <Trash2 className="h-4 w-4 text-destructive" />
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => !open && setRevokeTarget(null)}
        title="Revoke access?"
        description={`Remove ${revokeTarget?.permission ?? ""} access for “${truncate(revokeTarget?.principal_name ?? "", 60)}”?`}
        confirmLabel="Revoke"
        destructive
        loading={revokeMutation.isPending}
        onConfirm={() => {
          if (!revokeTarget) return;
          void revokeMutation.mutateAsync(revokeTarget.id).then(() => {
            toast.success("Access revoked");
            setRevokeTarget(null);
          });
        }}
      />
    </div>
  );
}
