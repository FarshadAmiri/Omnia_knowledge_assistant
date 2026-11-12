"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, getErrorMessage } from "@/lib/api";
import { qk } from "@/lib/keys";
import type {
  AuditLog,
  CreateAdminUserBody,
  CreateOrgUserBody,
  Membership,
  Organization,
  OrgMember,
  OrgRoleAssignment,
  OrgUsageSummary,
  Paginated,
  Role,
  SetOrgRoleBody,
  Team,
  TeamMember,
  UpdateAdminUserBody,
  User,
} from "@/types/api";

const LISTS_STALE = 15_000;

// ── Organizations & teams ───────────────────────────────────────────────────

export function useOrganizations() {
  return useQuery({
    queryKey: qk.organizations,
    queryFn: ({ signal }) => api.get<Organization[]>("/organizations", undefined, signal),
    staleTime: LISTS_STALE,
  });
}

export function useOrganization(id: string | null) {
  return useQuery({
    queryKey: qk.organization(id ?? ""),
    queryFn: ({ signal }) =>
      api.get<Organization & { my_role: Role }>(`/organizations/${id}`, undefined, signal),
    enabled: Boolean(id),
    staleTime: 30_000,
  });
}

export function useOrgMembers(orgId: string | null) {
  return useQuery({
    queryKey: qk.orgMembers(orgId ?? ""),
    queryFn: ({ signal }) => api.get<OrgMember[]>(`/organizations/${orgId}/members`, undefined, signal),
    enabled: Boolean(orgId),
    staleTime: LISTS_STALE,
  });
}

export function useTeams(orgId: string | null) {
  return useQuery({
    queryKey: qk.teams(orgId ?? ""),
    queryFn: ({ signal }) => api.get<Team[]>(`/organizations/${orgId}/teams`, undefined, signal),
    enabled: Boolean(orgId),
    staleTime: LISTS_STALE,
  });
}

export function useTeamMembers(teamId: string | null) {
  return useQuery({
    queryKey: qk.teamMembers(teamId ?? ""),
    queryFn: ({ signal }) => api.get<TeamMember[]>(`/teams/${teamId}/members`, undefined, signal),
    enabled: Boolean(teamId),
    staleTime: LISTS_STALE,
  });
}

/**
 * POST /organizations may return either the created organization or the
 * creator's membership — normalize both shapes into a Membership.
 */
export type CreateOrgResponse = Partial<Membership> & Partial<Organization>;

function normalizeCreateOrgResponse(data: CreateOrgResponse): Membership {
  const organization: Organization = {
    id: data.organization?.id ?? data.id ?? "",
    name: data.organization?.name ?? data.name ?? "",
    slug: data.organization?.slug ?? data.slug ?? "",
    type: data.organization?.type ?? "organization",
    status: data.organization?.status ?? "active",
    created_at: data.organization?.created_at ?? new Date().toISOString(),
  };
  return { organization, role: data.role ?? "org_admin" };
}

export function useCreateOrganization() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: { name: string; slug?: string }) =>
      normalizeCreateOrgResponse(await api.post<CreateOrgResponse>("/organizations", body)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["organizations"] });
    },
    onError: (error) => toast.error("Create organization failed", { description: getErrorMessage(error) }),
  });
}

export function useAddOrgMember(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { email: string; role: string }) =>
      api.post<OrgMember>(`/organizations/${orgId}/members`, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.orgMembers(orgId) });
    },
    onError: (error) => toast.error("Add member failed", { description: getErrorMessage(error) }),
  });
}

/**
 * POST /organizations/{id}/members with create_account — org-admin user
 * creation (Addendum 3): creates the platform account (password required)
 * and adds it to the organization in one transaction. Never sends
 * is_platform_admin.
 */
export function useCreateOrgUser(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateOrgUserBody) =>
      api.post<OrgMember>(`/organizations/${orgId}/members`, body),
    onSuccess: (member) => {
      toast.success("User created", { description: member.user.email });
      void queryClient.invalidateQueries({ queryKey: qk.orgMembers(orgId) });
    },
    onError: (error) => toast.error("Create user failed", { description: getErrorMessage(error) }),
  });
}

export function useUpdateOrgMemberRole(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { userId: string; role: string }) =>
      api.patch<OrgMember>(`/organizations/${orgId}/members/${input.userId}`, { role: input.role }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.orgMembers(orgId) });
    },
    onError: (error) => toast.error("Role update failed", { description: getErrorMessage(error) }),
  });
}

export function useRemoveOrgMember(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api.delete<void>(`/organizations/${orgId}/members/${userId}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.orgMembers(orgId) });
    },
    onError: (error) => toast.error("Remove member failed", { description: getErrorMessage(error) }),
  });
}

export function useCreateTeam(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; description?: string }) =>
      api.post<Team>(`/organizations/${orgId}/teams`, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.teams(orgId) });
    },
    onError: (error) => toast.error("Create team failed", { description: getErrorMessage(error) }),
  });
}

export function useDeleteTeam(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (teamId: string) => api.delete<void>(`/teams/${teamId}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.teams(orgId) });
    },
    onError: (error) => toast.error("Delete team failed", { description: getErrorMessage(error) }),
  });
}

export function useAddTeamMember(teamId: string, orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { email: string }) => api.post<TeamMember>(`/teams/${teamId}/members`, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.teamMembers(teamId) });
      void queryClient.invalidateQueries({ queryKey: qk.teams(orgId) });
    },
    onError: (error) => toast.error("Add member failed", { description: getErrorMessage(error) }),
  });
}

export function useRemoveTeamMember(teamId: string, orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api.delete<void>(`/teams/${teamId}/members/${userId}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.teamMembers(teamId) });
      void queryClient.invalidateQueries({ queryKey: qk.teams(orgId) });
    },
    onError: (error) => toast.error("Remove member failed", { description: getErrorMessage(error) }),
  });
}

// ── Admin ───────────────────────────────────────────────────────────────────

export function useAdminUsers(query: string, page: number) {
  return useQuery({
    queryKey: qk.adminUsers(query, page),
    queryFn: ({ signal }) =>
      api.get<Paginated<User>>("/admin/users", { q: query || undefined, page, page_size: 20 }, signal),
    staleTime: LISTS_STALE,
  });
}

export function useSetUserActive() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { userId: string; isActive: boolean }) =>
      api.patch<User>(`/admin/users/${input.userId}`, { is_active: input.isActive }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (error) => toast.error("Update failed", { description: getErrorMessage(error) }),
  });
}

/** POST /admin/users → 201 User (v2, platform_admin only). */
export function useCreateAdminUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateAdminUserBody) => api.post<User>("/admin/users", body),
    onSuccess: (user) => {
      toast.success("User created", { description: user.email });
      void queryClient.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (error) => toast.error("Create user failed", { description: getErrorMessage(error) }),
  });
}

/**
 * PATCH /admin/users/{id} — name, active flag and optional password reset
 * (password reset revokes all refresh tokens).
 */
export function useUpdateAdminUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { userId: string; body: UpdateAdminUserBody }) =>
      api.patch<User>(`/admin/users/${input.userId}`, input.body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (error) => toast.error("Update user failed", { description: getErrorMessage(error) }),
  });
}

/** PATCH /admin/users/{id}/org-role — requires platform admin or that org's org_admin. */
export function useSetUserOrgRole() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { userId: string } & SetOrgRoleBody) =>
      api.patch<OrgRoleAssignment>(`/admin/users/${input.userId}/org-role`, {
        organization_id: input.organization_id,
        role: input.role,
      }),
    onSuccess: (data) => {
      toast.success("Organization role updated", {
        description: `${data.user_id.slice(0, 8)} → ${data.role}`,
      });
      void queryClient.invalidateQueries({ queryKey: ["admin"] });
      void queryClient.invalidateQueries({ queryKey: ["organizations"] });
    },
    onError: (error) => toast.error("Role update failed", { description: getErrorMessage(error) }),
  });
}

export function useSetMemberProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      userId: string;
      organization_id: string;
      job_title: string | null;
      responsibilities: string | null;
    }) =>
      api.patch<OrgRoleAssignment>(
        `/organizations/${input.organization_id}/members/${input.userId}/profile`,
        { job_title: input.job_title, responsibilities: input.responsibilities },
      ),
    onSuccess: () => {
      toast.success("Member role context saved", {
        description: "The RAG agent will use this for intent, expansion and answers.",
      });
      void queryClient.invalidateQueries({ queryKey: ["organizations"] });
    },
    onError: (error) => toast.error("Profile update failed", { description: getErrorMessage(error) }),
  });
}

export function useAuditLogs(limit: number) {
  return useQuery({
    queryKey: qk.auditLogs(limit),
    // backend returns a paginated envelope {items, total, page, page_size}
    queryFn: ({ signal }) =>
      api.get<{ items: AuditLog[]; total: number }>("/admin/audit-logs", { limit }, signal),
    select: (data) => (Array.isArray(data) ? data : (data?.items ?? [])),
    staleTime: 30_000,
  });
}

export function useOrgUsage(orgId: string | null) {
  return useQuery({
    queryKey: qk.orgUsage(orgId ?? ""),
    queryFn: ({ signal }) => api.get<OrgUsageSummary>(`/admin/organizations/${orgId}/usage`, undefined, signal),
    enabled: Boolean(orgId),
    staleTime: 30_000,
  });
}
