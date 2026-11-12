"use client";

import { useState } from "react";
import {
  Building2,
  ChevronDown,
  ChevronRight,
  Mail,
  Plus,
  Trash2,
  UserPlus,
  UsersRound,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorState } from "@/components/error-state";
import { EmptyState } from "@/components/empty-state";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { RoleBadge } from "@/components/status-badge";
import { useActiveMembership, useAuthStore } from "@/stores/auth";
import {
  useAddOrgMember,
  useAddTeamMember,
  useCreateOrganization,
  useCreateTeam,
  useDeleteTeam,
  useOrgMembers,
  useOrgUsage,
  useOrganizations,
  useRemoveOrgMember,
  useRemoveTeamMember,
  useTeamMembers,
  useTeams,
  useUpdateOrgMemberRole,
} from "@/hooks/use-organizations";
import { ROLES } from "@/lib/constants";
import type { Team } from "@/types/api";
import { formatDate, isValidEmail, titleCase } from "@/lib/utils";
import { getErrorMessage } from "@/lib/api";

function OrgUsageCard({ orgId }: { orgId: string }) {
  const usageQuery = useOrgUsage(orgId);
  if (usageQuery.isPending) return <Skeleton className="h-16 w-full rounded-lg" />;
  if (usageQuery.isError) return null;
  const data = usageQuery.data;
  const entries = Object.entries(data).filter(([, v]) => typeof v === "number");
  if (entries.length === 0) return null;
  return (
    <div className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-muted/20 p-3 sm:grid-cols-4">
      {entries.map(([key, value]) => (
        <div key={key} className="text-center">
          <p className="text-lg font-semibold tabular-nums">{(value as number).toLocaleString()}</p>
          <p className="text-[11px] text-muted-foreground">{titleCase(key.replace(/_/g, " "))}</p>
        </div>
      ))}
    </div>
  );
}

function TeamRow({ team, orgId }: { team: Team; orgId: string }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const membersQuery = useTeamMembers(open ? team.id : null);
  const addMember = useAddTeamMember(team.id, orgId);
  const removeMember = useRemoveTeamMember(team.id, orgId);
  const deleteTeam = useDeleteTeam(orgId);
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <div className="rounded-xl border border-border bg-card">
      <div className="flex items-center gap-2 p-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          aria-expanded={open}
        >
          {open ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{team.name}</span>
          <Badge variant="muted">{team.member_count} members</Badge>
        </button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Delete team ${team.name}`}
          onClick={() => setConfirmDelete(true)}
        >
          <Trash2 className="h-4 w-4 text-destructive" />
        </Button>
      </div>
      {open && (
        <div className="border-t border-border p-3">
          <div className="mb-3 flex gap-2">
            <Input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="user@example.com"
              className="h-8 text-xs"
              type="email"
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!isValidEmail(email) || addMember.isPending}
              onClick={() => {
                void addMember
                  .mutateAsync({ email: email.trim() })
                  .then(() => {
                    setEmail("");
                    toast.success("Member added to team");
                  })
                  .catch((error) => toast.error("Add failed", { description: getErrorMessage(error) }));
              }}
            >
              <UserPlus className="h-3.5 w-3.5" />
              Add
            </Button>
          </div>
          {membersQuery.isPending ? (
            <Skeleton className="h-16 w-full rounded-lg" />
          ) : (
            <ul className="space-y-1">
              {(membersQuery.data ?? []).map((m) => (
                <li key={m.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/40">
                  <Mail className="h-3.5 w-3.5 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">
                    {m.user.full_name || m.user.email}
                    <span className="ml-1.5 text-xs text-muted-foreground">{m.user.email}</span>
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${m.user.email}`}
                    onClick={() => {
                      void removeMember.mutateAsync(m.user.id);
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </li>
              ))}
              {(membersQuery.data ?? []).length === 0 && (
                <li className="px-2 py-2 text-xs text-muted-foreground">No members yet.</li>
              )}
            </ul>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete team?"
        description={`“${team.name}” will be removed. Knowledge base grants tied to this team stop applying.`}
        confirmLabel="Delete team"
        destructive
        loading={deleteTeam.isPending}
        onConfirm={() => {
          void deleteTeam
            .mutateAsync(team.id)
            .then(() => {
              toast.success("Team deleted");
              setConfirmDelete(false);
            })
            .catch((error) => toast.error("Delete failed", { description: getErrorMessage(error) }));
        }}
      />
    </div>
  );
}

function OrgDetail({ orgId }: { orgId: string }) {
  const membersQuery = useOrgMembers(orgId);
  const teamsQuery = useTeams(orgId);
  const me = useAuthStore((s) => s.user);
  const activeMembership = useActiveMembership();
  const addMember = useAddOrgMember(orgId);
  const updateRole = useUpdateOrgMemberRole(orgId);
  const removeMember = useRemoveOrgMember(orgId);
  const createTeam = useCreateTeam(orgId);

  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const [teamName, setTeamName] = useState("");
  const [removeTarget, setRemoveTarget] = useState<{ id: string; email: string } | null>(null);

  const memberships = useAuthStore((s) => s.memberships);
  const myRole = memberships.find((m) => m.organization.id === orgId)?.role;
  const canManage = myRole === "org_admin" || me?.is_platform_admin === true;
  const isCurrentOrg = activeMembership?.organization.id === orgId;

  const members = membersQuery.data ?? [];

  return (
    <div className="space-y-5">
      <OrgUsageCard orgId={orgId} />

      <div className="rounded-xl border border-border bg-card p-4">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <UsersRound className="h-4 w-4 text-indigo-500" />
            Members
          </h3>
          {isCurrentOrg && <Badge variant="indigo">current</Badge>}
        </div>
        {canManage && (
          <div className="mb-3 grid gap-2 sm:grid-cols-[1.6fr_1fr_auto]">
            <Input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="user@example.com"
              type="email"
              className="h-9"
            />
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger className="h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => (
                  <SelectItem key={r} value={r}>
                    {titleCase(r)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="gradient"
              disabled={!isValidEmail(email) || addMember.isPending}
              onClick={() => {
                void addMember
                  .mutateAsync({ email: email.trim(), role })
                  .then(() => {
                    setEmail("");
                    toast.success("Member added");
                  })
                  .catch((error) => toast.error("Add failed", { description: getErrorMessage(error) }));
              }}
            >
              <UserPlus className="h-4 w-4" />
              Add member
            </Button>
          </div>
        )}
        {membersQuery.isPending ? (
          <div className="space-y-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-10 w-full rounded-lg" />
            ))}
          </div>
        ) : membersQuery.isError ? (
          <ErrorState error={membersQuery.error} onRetry={() => void membersQuery.refetch()} />
        ) : members.length === 0 ? (
          <p className="py-3 text-sm text-muted-foreground">No members.</p>
        ) : (
          <ul className="divide-y divide-border">
            {members.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-2 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {m.user.full_name || m.user.email}
                    {m.user.id === me?.id && (
                      <span className="ml-1.5 text-xs text-muted-foreground">(you)</span>
                    )}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {m.user.email} · joined {formatDate(m.joined_at)}
                  </p>
                </div>
                {canManage ? (
                  <>
                    <Select
                      value={m.role}
                      onValueChange={(v) => {
                        void updateRole
                          .mutateAsync({ userId: m.user.id, role: v })
                          .then(() => toast.success("Role updated"));
                      }}
                    >
                      <SelectTrigger className="h-8 w-40 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ROLES.map((r) => (
                          <SelectItem key={r} value={r}>
                            {titleCase(r)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove ${m.user.email}`}
                      onClick={() => setRemoveTarget({ id: m.user.id, email: m.user.email })}
                    >
                      <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                  </>
                ) : (
                  <RoleBadge role={m.role} />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="rounded-xl border border-border bg-card p-4">
        <h3 className="mb-3 text-sm font-semibold">Teams</h3>
        {canManage && (
          <div className="mb-3 flex gap-2">
            <Input
              value={teamName}
              onChange={(e) => setTeamName(e.target.value)}
              placeholder="New team name"
              className="h-9"
            />
            <Button
              variant="outline"
              disabled={!teamName.trim() || createTeam.isPending}
              onClick={() => {
                void createTeam
                  .mutateAsync({ name: teamName.trim() })
                  .then(() => {
                    setTeamName("");
                    toast.success("Team created");
                  })
                  .catch((error) => toast.error("Create failed", { description: getErrorMessage(error) }));
              }}
            >
              <Plus className="h-4 w-4" />
              Create
            </Button>
          </div>
        )}
        {teamsQuery.isPending ? (
          <Skeleton className="h-16 w-full rounded-lg" />
        ) : (teamsQuery.data ?? []).length === 0 ? (
          <p className="py-3 text-sm text-muted-foreground">No teams yet.</p>
        ) : (
          <div className="space-y-2">
            {(teamsQuery.data ?? []).map((team) => (
              <TeamRow key={team.id} team={team} orgId={orgId} />
            ))}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={removeTarget !== null}
        onOpenChange={(open) => !open && setRemoveTarget(null)}
        title="Remove member?"
        description={`${removeTarget?.email ?? ""} will lose access to this organization's resources.`}
        confirmLabel="Remove"
        destructive
        loading={removeMember.isPending}
        onConfirm={() => {
          if (!removeTarget) return;
          void removeMember
            .mutateAsync(removeTarget.id)
            .then(() => {
              toast.success("Member removed");
              setRemoveTarget(null);
            })
            .catch((error) => toast.error("Remove failed", { description: getErrorMessage(error) }));
        }}
      />
    </div>
  );
}

export function OrgsTab() {
  const orgsQuery = useOrganizations();
  const createOrg = useCreateOrganization();
  const isPlatformAdmin = useAuthStore((s) => s.user?.is_platform_admin ?? false);
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");

  const orgs = orgsQuery.data ?? [];
  const selected = orgs.find((o) => o.id === selectedOrgId) ?? null;

  return (
    <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
      <div className="space-y-3">
        <Button
          variant="gradient"
          className="w-full"
          onClick={() => setCreateOpen(true)}
          disabled={!isPlatformAdmin}
        >
          <Plus className="h-4 w-4" />
          New organization
        </Button>
        <p className="text-[11px] text-muted-foreground">
          Platform admins can create organizations. Org admins can view usage for their org.
        </p>
        {orgsQuery.isPending ? (
          <div className="space-y-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-16 w-full rounded-xl" />
            ))}
          </div>
        ) : orgsQuery.isError ? (
          <ErrorState error={orgsQuery.error} onRetry={() => void orgsQuery.refetch()} />
        ) : orgs.length === 0 ? (
          <EmptyState
            icon={Building2}
            title="No organizations"
            description="Your memberships will appear here."
          />
        ) : (
          <ul className="space-y-1.5">
            {orgs.map((org) => (
              <li key={org.id}>
                <button
                  type="button"
                  onClick={() => setSelectedOrgId(org.id)}
                  className={
                    "flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors " +
                    (selectedOrgId === org.id
                      ? "border-indigo-500/50 bg-indigo-500/10"
                      : "border-border bg-card hover:bg-accent")
                  }
                >
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500/15 to-violet-500/15 ring-1 ring-inset ring-indigo-500/25">
                    <Building2 className="h-4 w-4 text-indigo-500" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{org.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {org.slug} · {org.type}
                    </p>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        {selected ? (
          <OrgDetail orgId={selected.id} />
        ) : (
          <EmptyState
            icon={Building2}
            title="Select an organization"
            description="Pick an organization to manage its members and teams."
            className="h-full"
          />
        )}
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New organization</DialogTitle>
            <DialogDescription>
              You will become its org_admin. Members can be invited afterwards.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="org-name">Name</Label>
              <Input
                id="org-name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Acme Corp"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="org-slug">Slug (optional)</Label>
              <Input
                id="org-slug"
                value={newSlug}
                onChange={(e) => setNewSlug(e.target.value)}
                placeholder="acme"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="gradient"
              disabled={!newName.trim() || createOrg.isPending}
              onClick={() => {
                void createOrg
                  .mutateAsync({ name: newName.trim(), slug: newSlug.trim() || undefined })
                  .then((membership) => {
                    toast.success("Organization created", {
                      description: membership.organization.name,
                    });
                    setSelectedOrgId(membership.organization.id);
                    setCreateOpen(false);
                    setNewName("");
                    setNewSlug("");
                  })
                  .catch((error) =>
                    toast.error("Create failed", { description: getErrorMessage(error) }),
                  );
              }}
            >
              {createOrg.isPending ? "Creating…" : "Create"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
