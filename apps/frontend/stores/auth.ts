"use client";

import { useMemo } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import type { AuthSession, Membership, Tokens, User } from "@/types/api";
import { AUTH_STORAGE_KEY } from "@/lib/constants";

type AuthState = {
  user: User | null;
  tokens: Tokens | null;
  memberships: Membership[];
  activeOrgId: string | null;

  setSession: (session: AuthSession) => void;
  setMe: (user: User, memberships: Membership[]) => void;
  setTokens: (tokens: Tokens) => void;
  setActiveOrgId: (orgId: string) => void;
  logout: () => void;
};

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      tokens: null,
      memberships: [],
      activeOrgId: null,

      setSession: ({ user, tokens }) =>
        set((state) => ({
          user,
          tokens,
          memberships: state.memberships,
          activeOrgId: state.activeOrgId,
        })),

      setMe: (user, memberships) =>
        set((state) => {
          // Keep the persisted org if it is still valid, else pick the first membership.
          const stillValid =
            state.activeOrgId &&
            memberships.some((m) => m.organization.id === state.activeOrgId);
          return {
            user,
            memberships,
            activeOrgId: stillValid ? state.activeOrgId : (memberships[0]?.organization.id ?? null),
          };
        }),

      setTokens: (tokens) => set({ tokens }),

      setActiveOrgId: (orgId) => set({ activeOrgId: orgId }),

      logout: () =>
        set({ user: null, tokens: null, memberships: [], activeOrgId: null }),
    }),
    {
      name: AUTH_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        user: state.user,
        tokens: state.tokens,
        memberships: state.memberships,
        activeOrgId: state.activeOrgId,
      }),
    },
  ),
);

// ── Non-reactive accessors (safe outside React, e.g. inside lib/api.ts) ─────

export function getAuthState() {
  return useAuthStore.getState();
}

// ── Reactive selectors ──────────────────────────────────────────────────────

export function useActiveMembership(): Membership | null {
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const memberships = useAuthStore((s) => s.memberships);
  return memberships.find((m) => m.organization.id === activeOrgId) ?? memberships[0] ?? null;
}

export function useActiveOrg() {
  const membership = useActiveMembership();
  return membership?.organization ?? null;
}

/**
 * Memberships of real (non-personal) organizations where the user is org_admin.
 * Every account is auto-made org_admin of its own personal workspace, so
 * personal orgs never grant administration access.
 */
export function useOrgAdminMemberships(): Membership[] {
  const memberships = useAuthStore((s) => s.memberships);
  return useMemo(
    () =>
      memberships.filter(
        (m) => m.role === "org_admin" && m.organization.type !== "personal",
      ),
    [memberships],
  );
}

export function useIsOrgAdmin(): boolean {
  return useOrgAdminMemberships().length > 0;
}

export function useIsActiveAdmin(): boolean {
  const user = useAuthStore((s) => s.user);
  const isOrgAdmin = useIsOrgAdmin();
  return Boolean(user?.is_platform_admin || isOrgAdmin);
}

export function useIsPlatformAdmin(): boolean {
  const user = useAuthStore((s) => s.user);
  return Boolean(user?.is_platform_admin);
}
