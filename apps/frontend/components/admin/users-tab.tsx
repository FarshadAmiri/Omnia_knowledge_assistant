"use client";

import { useEffect, useMemo, useState } from "react";
import {
  KeyRound,
  MoreHorizontal,
  Search,
  ShieldCheck,
  UserCog,
  UserMinus,
  UserPlus,
  UsersRound,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ErrorState } from "@/components/error-state";
import { EmptyState } from "@/components/empty-state";
import { Pagination } from "@/components/pagination";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { RoleBadge } from "@/components/status-badge";
import {
  useAdminUsers,
  useCreateAdminUser,
  useCreateOrgUser,
  useOrganizations,
  useOrgMembers,
  useRemoveOrgMember,
  useSetUserActive,
  useSetUserOrgRole,
  useUpdateAdminUser,
} from "@/hooks/use-organizations";
import { ROLES } from "@/lib/constants";
import {
  useActiveMembership,
  useIsPlatformAdmin,
  useOrgAdminMemberships,
} from "@/stores/auth";
import { formatDate, hueFromString, initials, isValidEmail } from "@/lib/utils";
import { getErrorMessage } from "@/lib/api";
import type { Membership, OrgMember, User } from "@/types/api";

// ── Shared row avatar ───────────────────────────────────────────────────────

function UserAvatar({ user }: { user: User }) {
  return (
    <Avatar className="h-8 w-8">
      <AvatarFallback
        style={{
          backgroundColor: `hsl(${hueFromString(user.email)} 55% 88%)`,
          color: `hsl(${hueFromString(user.email)} 45% 30%)`,
        }}
      >
        {initials(user.full_name || user.email)}
      </AvatarFallback>
    </Avatar>
  );
}

// ── Platform admin: create user dialog ──────────────────────────────────────

function CreateUserDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const createMutation = useCreateAdminUser();
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);

  function reset() {
    setEmail("");
    setFullName("");
    setPassword("");
    setIsPlatformAdmin(false);
  }

  async function handleCreate() {
    try {
      await createMutation.mutateAsync({
        email: email.trim(),
        password,
        full_name: fullName.trim(),
        is_platform_admin: isPlatformAdmin || undefined,
      });
      onOpenChange(false);
      reset();
    } catch {
      // Toast handled by the hook.
    }
  }

  const valid = isValidEmail(email.trim()) && password.length >= 8 && fullName.trim().length > 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserPlus className="h-4 w-4 text-indigo-500" />
            Create user
          </DialogTitle>
          <DialogDescription>
            Creates a platform account directly — no self-registration required.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="new-user-email">Email</Label>
            <Input
              id="new-user-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="user@example.com"
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-user-name">Full name</Label>
            <Input
              id="new-user-name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Ada Lovelace"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-user-password">Password</Label>
            <Input
              id="new-user-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
            />
          </div>
          <div className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
            <div className="min-w-0">
              <Label className="text-xs">Platform admin</Label>
              <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                Full access to user management, evaluations and all organizations.
              </p>
            </div>
            <Switch checked={isPlatformAdmin} onCheckedChange={setIsPlatformAdmin} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="gradient"
            disabled={!valid || createMutation.isPending}
            onClick={() => void handleCreate()}
          >
            {createMutation.isPending ? "Creating…" : "Create user"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Platform admin: edit user dialog ────────────────────────────────────────

function EditUserDialog({
  user,
  onClose,
}: {
  user: User | null;
  onClose: () => void;
}) {
  const updateMutation = useUpdateAdminUser();
  const [fullName, setFullName] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [password, setPassword] = useState("");

  useEffect(() => {
    if (user) {
      setFullName(user.full_name);
      setIsActive(user.is_active);
      setPassword("");
    }
  }, [user]);

  async function handleSave() {
    if (!user) return;
    const body: { full_name?: string; is_active?: boolean; password?: string } = {};
    if (fullName.trim() && fullName.trim() !== user.full_name) body.full_name = fullName.trim();
    if (isActive !== user.is_active) body.is_active = isActive;
    if (password.length > 0) body.password = password;
    if (Object.keys(body).length === 0) {
      toast.info("Nothing to change");
      onClose();
      return;
    }
    try {
      await updateMutation.mutateAsync({ userId: user.id, body });
      toast.success("User updated", { description: user.email });
      onClose();
    } catch {
      // Toast handled by the hook.
    }
  }

  return (
    <Dialog open={user !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserCog className="h-4 w-4 text-indigo-500" />
            Edit user
          </DialogTitle>
          <DialogDescription className="truncate">{user?.email ?? ""}</DialogDescription>
        </DialogHeader>
        {user && (
          <>
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="edit-user-name">Full name</Label>
                <Input
                  id="edit-user-name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder={user.full_name || "—"}
                />
              </div>
              <div className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
                <div className="min-w-0">
                  <Label className="text-xs">Active</Label>
                  <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                    Inactive users cannot sign in.
                  </p>
                </div>
                <Switch checked={isActive} onCheckedChange={setIsActive} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-user-password" className="flex items-center gap-1.5">
                  <KeyRound className="h-3.5 w-3.5" />
                  Reset password
                </Label>
                <Input
                  id="edit-user-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Leave empty to keep the current password"
                />
                <p className="text-[11px] text-muted-foreground">
                  Resetting revokes all of the user&apos;s sessions.
                </p>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant="gradient"
                disabled={updateMutation.isPending}
                onClick={() => void handleSave()}
              >
                {updateMutation.isPending ? "Saving…" : "Save changes"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── Platform admin: set org role dialog ─────────────────────────────────────

function SetOrgRoleDialog({
  user,
  onClose,
}: {
  user: User | null;
  onClose: () => void;
}) {
  const orgsQuery = useOrganizations();
  const roleMutation = useSetUserOrgRole();
  const [organizationId, setOrganizationId] = useState("");
  const [role, setRole] = useState<string>("member");

  const orgs = orgsQuery.data ?? [];

  // Reset the pickers whenever a different user is opened.
  useEffect(() => {
    if (user) setRole("member");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // Default to the first organization once the list arrives.
  useEffect(() => {
    if (!organizationId && orgs.length > 0) setOrganizationId(orgs[0].id);
  }, [orgs, organizationId]);

  async function handleSave() {
    if (!user || !organizationId) return;
    try {
      await roleMutation.mutateAsync({ userId: user.id, organization_id: organizationId, role });
      onClose();
    } catch {
      // Toast handled by the hook.
    }
  }

  return (
    <Dialog open={user !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-violet-500" />
            Set organization role
          </DialogTitle>
          <DialogDescription className="truncate">
            Role in one of your organizations for {user?.full_name || user?.email || ""}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Organization</Label>
            {orgsQuery.isPending ? (
              <Skeleton className="h-9 w-full" />
            ) : orgs.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                You don&apos;t belong to any organizations.
              </p>
            ) : (
              <Select value={organizationId} onValueChange={setOrganizationId}>
                <SelectTrigger>
                  <SelectValue placeholder="Pick an organization" />
                </SelectTrigger>
                <SelectContent>
                  {orgs.map((org) => (
                    <SelectItem key={org.id} value={org.id}>
                      {org.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div className="space-y-1.5">
            <Label>Role</Label>
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => (
                  <SelectItem key={r} value={r}>
                    <span className="capitalize">{r.replace("_", " ")}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="gradient"
            disabled={!organizationId || roleMutation.isPending}
            onClick={() => void handleSave()}
          >
            {roleMutation.isPending ? "Updating…" : "Set role"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Platform admin: users tab (full CRUD) ───────────────────────────────────

function PlatformUsersTab() {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [createOpen, setCreateOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [roleUser, setRoleUser] = useState<User | null>(null);
  const usersQuery = useAdminUsers(query.trim(), page);
  const setActiveMutation = useSetUserActive();

  const users = usersQuery.data?.items ?? [];

  function toggleActive(userId: string, isActive: boolean, name: string) {
    void setActiveMutation
      .mutateAsync({ userId, isActive })
      .then(() =>
        toast.success(isActive ? "User activated" : "User deactivated", { description: name }),
      )
      .catch((error) => toast.error("Update failed", { description: getErrorMessage(error) }));
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-sm">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder="Search by name or email"
            className="h-8 pl-8 text-xs"
          />
        </div>
        <Badge variant="muted" className="tabular-nums">
          {usersQuery.data?.total ?? 0} users
        </Badge>
        <Button variant="gradient" size="sm" className="ml-auto" onClick={() => setCreateOpen(true)}>
          <UserPlus className="h-3.5 w-3.5" />
          Create user
        </Button>
      </div>

      {usersQuery.isPending ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full rounded-lg" />
          ))}
        </div>
      ) : usersQuery.isError ? (
        <ErrorState error={usersQuery.error} onRetry={() => void usersQuery.refetch()} />
      ) : users.length === 0 ? (
        <EmptyState icon={UsersRound} title="No users found" description="Try a different search." />
      ) : (
        <>
          <div className="rounded-xl border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>User</TableHead>
                  <TableHead className="hidden sm:table-cell">Joined</TableHead>
                  <TableHead className="hidden md:table-cell">Role</TableHead>
                  <TableHead>Active</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.map((user) => (
                  <TableRow key={user.id}>
                    <TableCell>
                      <div className="flex items-center gap-2.5">
                        <UserAvatar user={user} />
                        <div className="min-w-0">
                          <p className="flex items-center gap-1.5 truncate text-sm font-medium">
                            {user.full_name || "—"}
                            {user.is_platform_admin && (
                              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-violet-500" />
                            )}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">{user.email}</p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-sm text-muted-foreground sm:table-cell">
                      {formatDate(user.created_at)}
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <RoleBadge role={user.is_platform_admin ? "platform_admin" : "member"} />
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={user.is_active}
                        onCheckedChange={(v) => toggleActive(user.id, v, user.full_name || user.email)}
                        disabled={setActiveMutation.isPending}
                        aria-label={`Toggle active for ${user.email}`}
                      />
                    </TableCell>
                    <TableCell>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Actions for ${user.email}`}
                          >
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuLabel>{user.full_name || user.email}</DropdownMenuLabel>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onSelect={() => setEditingUser(user)}>
                            <UserCog className="h-4 w-4" />
                            Edit user
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => setRoleUser(user)}>
                            <ShieldCheck className="h-4 w-4" />
                            Set org role
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pagination
            page={page}
            pageSize={20}
            total={usersQuery.data?.total ?? 0}
            onPageChange={setPage}
          />
        </>
      )}

      <CreateUserDialog open={createOpen} onOpenChange={setCreateOpen} />
      <EditUserDialog user={editingUser} onClose={() => setEditingUser(null)} />
      <SetOrgRoleDialog user={roleUser} onClose={() => setRoleUser(null)} />
    </div>
  );
}

// ── Org admin: create user dialog (Addendum 3) ──────────────────────────────

function OrgCreateUserDialog({
  open,
  onOpenChange,
  orgs,
  defaultOrgId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Organizations administered by the current user. */
  orgs: Membership[];
  defaultOrgId: string;
}) {
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("member");
  const [orgId, setOrgId] = useState(defaultOrgId);

  // Reset the form and re-resolve the default org whenever the dialog opens.
  useEffect(() => {
    if (!open) return;
    setEmail("");
    setFullName("");
    setPassword("");
    setRole("member");
    setOrgId(defaultOrgId);
  }, [open, defaultOrgId]);

  const createMutation = useCreateOrgUser(orgId);

  async function handleCreate() {
    try {
      // Addendum 3: create_account lets the backend create the platform
      // account (password required) and add it to the org in one call.
      // is_platform_admin is intentionally never sent by org admins.
      await createMutation.mutateAsync({
        email: email.trim(),
        role,
        create_account: true,
        full_name: fullName.trim(),
        password,
      });
      onOpenChange(false);
    } catch {
      // Toast handled by the hook.
    }
  }

  const valid =
    isValidEmail(email.trim()) && password.length >= 8 && fullName.trim().length > 0 && Boolean(orgId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserPlus className="h-4 w-4 text-indigo-500" />
            Create user
          </DialogTitle>
          <DialogDescription>User is created and added to your organization.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {orgs.length > 1 && (
            <div className="space-y-1.5">
              <Label>Organization</Label>
              <Select value={orgId} onValueChange={setOrgId}>
                <SelectTrigger>
                  <SelectValue placeholder="Pick an organization" />
                </SelectTrigger>
                <SelectContent>
                  {orgs.map((m) => (
                    <SelectItem key={m.organization.id} value={m.organization.id}>
                      {m.organization.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="org-user-email">Email</Label>
            <Input
              id="org-user-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="user@example.com"
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="org-user-name">Full name</Label>
            <Input
              id="org-user-name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Ada Lovelace"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="org-user-password">Password</Label>
            <Input
              id="org-user-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
            />
          </div>
          <div className="space-y-1.5">
            <Label>Role in organization</Label>
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => (
                  <SelectItem key={r} value={r}>
                    <span className="capitalize">{r.replace("_", " ")}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="gradient"
            disabled={!valid || createMutation.isPending}
            onClick={() => void handleCreate()}
          >
            {createMutation.isPending ? "Creating…" : "Create user"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Org admin: change org role dialog ───────────────────────────────────────

function OrgRoleDialog({
  member,
  orgId,
  orgName,
  onClose,
}: {
  member: OrgMember | null;
  orgId: string;
  orgName: string;
  onClose: () => void;
}) {
  const roleMutation = useSetUserOrgRole();
  const [role, setRole] = useState("member");

  // Pre-select the member's current role whenever a different member is opened.
  useEffect(() => {
    if (member) setRole(member.role);
  }, [member]);

  async function handleSave() {
    if (!member || !orgId) return;
    try {
      await roleMutation.mutateAsync({ userId: member.user.id, organization_id: orgId, role });
      onClose();
    } catch {
      // Toast handled by the hook.
    }
  }

  return (
    <Dialog open={member !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-violet-500" />
            Change org role
          </DialogTitle>
          <DialogDescription className="truncate">
            Role in {orgName} for {member?.user.full_name || member?.user.email || ""}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label>Role</Label>
          <Select value={role} onValueChange={setRole}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ROLES.map((r) => (
                <SelectItem key={r} value={r}>
                  <span className="capitalize">{r.replace("_", " ")}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="gradient"
            disabled={!member || roleMutation.isPending}
            onClick={() => void handleSave()}
          >
            {roleMutation.isPending ? "Updating…" : "Set role"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Org admin: users tab (org-scoped member management) ─────────────────────

function OrgUsersTab() {
  const orgAdminMemberships = useOrgAdminMemberships();
  const activeMembership = useActiveMembership();

  const [selectedOrgId, setSelectedOrgId] = useState("");
  const [query, setQuery] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [roleMember, setRoleMember] = useState<OrgMember | null>(null);
  const [removeTarget, setRemoveTarget] = useState<OrgMember | null>(null);

  // Default to the active organization when it is one the user administers,
  // otherwise the first administered organization.
  useEffect(() => {
    if (selectedOrgId && orgAdminMemberships.some((m) => m.organization.id === selectedOrgId)) return;
    const activeId = activeMembership?.organization.id;
    const fallback =
      orgAdminMemberships.find((m) => m.organization.id === activeId)?.organization.id ??
      orgAdminMemberships[0]?.organization.id ??
      "";
    setSelectedOrgId(fallback);
  }, [orgAdminMemberships, activeMembership, selectedOrgId]);

  const selectedOrg =
    orgAdminMemberships.find((m) => m.organization.id === selectedOrgId)?.organization ?? null;

  const membersQuery = useOrgMembers(selectedOrgId || null);
  const removeMutation = useRemoveOrgMember(selectedOrgId);

  const members = useMemo(() => membersQuery.data ?? [], [membersQuery.data]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return members;
    return members.filter(
      (m) =>
        m.user.full_name.toLowerCase().includes(q) || m.user.email.toLowerCase().includes(q),
    );
  }, [members, query]);

  function handleRemove() {
    if (!removeTarget) return;
    void removeMutation
      .mutateAsync(removeTarget.user.id)
      .then(() => {
        toast.success("Member removed", { description: removeTarget.user.email });
        setRemoveTarget(null);
      })
      .catch((error) => toast.error("Remove failed", { description: getErrorMessage(error) }));
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-sm">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name or email"
            className="h-8 pl-8 text-xs"
          />
        </div>
        {orgAdminMemberships.length > 1 && (
          <Select value={selectedOrgId} onValueChange={setSelectedOrgId}>
            <SelectTrigger className="h-8 w-48 text-xs">
              <SelectValue placeholder="Organization" />
            </SelectTrigger>
            <SelectContent>
              {orgAdminMemberships.map((m) => (
                <SelectItem key={m.organization.id} value={m.organization.id}>
                  {m.organization.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {selectedOrg && orgAdminMemberships.length === 1 && (
          <Badge variant="muted" className="max-w-48 truncate">
            {selectedOrg.name}
          </Badge>
        )}
        <Badge variant="muted" className="tabular-nums">
          {members.length} members
        </Badge>
        <Button variant="gradient" size="sm" className="ml-auto" onClick={() => setCreateOpen(true)}>
          <UserPlus className="h-3.5 w-3.5" />
          Create user
        </Button>
      </div>

      {membersQuery.isPending ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full rounded-lg" />
          ))}
        </div>
      ) : membersQuery.isError ? (
        <ErrorState error={membersQuery.error} onRetry={() => void membersQuery.refetch()} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={UsersRound}
          title={members.length === 0 ? "No members yet" : "No members found"}
          description={
            members.length === 0
              ? "Create a user or share the organization so people can join."
              : "Try a different search."
          }
        />
      ) : (
        <div className="rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead className="hidden sm:table-cell">Joined</TableHead>
                <TableHead className="hidden md:table-cell">Org role</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((member) => (
                <TableRow key={member.id}>
                  <TableCell>
                    <div className="flex items-center gap-2.5">
                      <UserAvatar user={member.user} />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{member.user.full_name || "—"}</p>
                        <p className="truncate text-xs text-muted-foreground">{member.user.email}</p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground sm:table-cell">
                    {formatDate(member.joined_at)}
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <RoleBadge role={member.role} />
                  </TableCell>
                  <TableCell>
                    {/* Only members of the administered org are listed, so every
                        row is safe to manage; actions are org-scoped. */}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Actions for ${member.user.email}`}
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuLabel>{member.user.full_name || member.user.email}</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={() => setRoleMember(member)}>
                          <ShieldCheck className="h-4 w-4" />
                          Change org role
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          onSelect={() => setRemoveTarget(member)}
                        >
                          <UserMinus className="h-4 w-4" />
                          Remove from organization
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <OrgCreateUserDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        orgs={orgAdminMemberships}
        defaultOrgId={selectedOrgId}
      />
      <OrgRoleDialog
        member={roleMember}
        orgId={selectedOrgId}
        orgName={selectedOrg?.name ?? "your organization"}
        onClose={() => setRoleMember(null)}
      />
      <ConfirmDialog
        open={removeTarget !== null}
        onOpenChange={(open) => !open && setRemoveTarget(null)}
        title="Remove from organization?"
        description={`${
          removeTarget?.user.full_name || removeTarget?.user.email || ""
        } will lose access to ${selectedOrg?.name ?? "this organization"}'s resources.`}
        confirmLabel="Remove"
        destructive
        loading={removeMutation.isPending}
        onConfirm={handleRemove}
      />
    </div>
  );
}

// ── Tab dispatcher ──────────────────────────────────────────────────────────

export function UsersTab() {
  const isPlatformAdmin = useIsPlatformAdmin();
  return isPlatformAdmin ? <PlatformUsersTab /> : <OrgUsersTab />;
}
