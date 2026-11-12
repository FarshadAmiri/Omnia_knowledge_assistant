"use client";

import { useState } from "react";
import { ChevronsUpDown, Building2, User as UserIcon, Check, Plus } from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";
import { useAuthStore, useActiveMembership } from "@/stores/auth";
import { useCreateOrganization } from "@/hooks/use-organizations";
import { ORG_SCOPED_KEY_PREFIXES } from "@/lib/keys";
import type { MeResponse } from "@/types/api";
import type { Membership } from "@/types/api";

export function OrgSwitcher() {
  const memberships = useAuthStore((s) => s.memberships);
  const active = useActiveMembership();
  const queryClient = useQueryClient();
  const createOrg = useCreateOrganization();
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");

  function switchTo(membership: Membership) {
    if (membership.organization.id === active?.organization.id) return;
    useAuthStore.getState().setActiveOrgId(membership.organization.id);
    // Invalidate all org-scoped data so lists/creation target the new org.
    for (const prefix of ORG_SCOPED_KEY_PREFIXES) {
      void queryClient.invalidateQueries({ queryKey: [prefix] });
    }
    toast.success(`Switched to ${membership.organization.name}`);
  }

  async function handleCreate() {
    const name = newName.trim();
    if (!name) return;
    try {
      const org = await createOrg.mutateAsync({ name });
      // Refresh memberships (the creator becomes org_admin of the new org),
      // switch to it, and surface the newly unlocked Administration panel.
      const me = await api.get<MeResponse>("/auth/me");
      useAuthStore.getState().setMe(me.user, me.memberships);
      const created = me.memberships.find((m) => m.organization.id === org.organization.id);
      if (created) {
        useAuthStore.getState().setActiveOrgId(org.organization.id);
        for (const prefix of ORG_SCOPED_KEY_PREFIXES) {
          void queryClient.invalidateQueries({ queryKey: [prefix] });
        }
      }
      setCreateOpen(false);
      setNewName("");
      toast.success(`Organization "${org.organization.name}" created — you are its org admin.`, {
        description: "The Administration panel (users, teams, evaluations) is now available in the sidebar.",
      });
    } catch {
      // error toast already surfaced by the mutation hook
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="h-9 max-w-[220px] gap-2 px-2.5 font-normal">
          {active?.organization.type === "personal" ? (
            <UserIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
          ) : (
            <Building2 className="h-4 w-4 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate text-sm font-medium">
            {active?.organization.name ?? "No organization"}
          </span>
          <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          Organizations
        </DropdownMenuLabel>
        {memberships.length === 0 && (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">No memberships yet.</p>
        )}
        {memberships.map((m) => {
          const isActive = m.organization.id === active?.organization.id;
          return (
            <DropdownMenuItem key={m.organization.id} onSelect={() => switchTo(m)} className="gap-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{m.organization.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {m.role.replace("_", " ")} · {m.organization.type}
                </span>
              </span>
              {isActive && <Check className="h-4 w-4 shrink-0 text-indigo-500" />}
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            setCreateOpen(true);
          }}
          className="gap-2"
        >
          <Plus className="h-4 w-4 text-indigo-500" />
          <span className="text-sm font-medium">New organization</span>
        </DropdownMenuItem>
      </DropdownMenuContent>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Create organization</DialogTitle>
            <DialogDescription>
              You become its org admin: manage members, teams, permissions and run RAG
              evaluations from the Administration panel.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="new-org-name">Organization name</Label>
            <Input
              id="new-org-name"
              value={newName}
              placeholder="Acme Robotics"
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && newName.trim()) void handleCreate();
              }}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="gradient"
              disabled={!newName.trim() || createOrg.isPending}
              onClick={() => void handleCreate()}
            >
              {createOrg.isPending ? "Creating…" : "Create organization"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </DropdownMenu>
  );
}
