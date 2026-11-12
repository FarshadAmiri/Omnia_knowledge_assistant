"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { useAuthStore } from "@/stores/auth";
import type { MeResponse } from "@/types/api";
import { LogoMark } from "@/components/logo";

/**
 * Guards authenticated routes. Renders a splash while the persisted store
 * hydrates, redirects to /login when unauthenticated, and refreshes
 * user + memberships on mount.
 */
export function AuthGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const tokens = useAuthStore((s) => s.tokens);
  const [hydrated, setHydrated] = useState(false);
  const [authed, setAuthed] = useState(false);

  useEffect(() => {
    const unsub = useAuthStore.persist.onFinishHydration(() => setHydrated(true));
    if (useAuthStore.persist.hasHydrated()) setHydrated(true);
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    if (!tokens) {
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
      return;
    }
    setAuthed(true);
    // Refresh profile + memberships in the background (also refreshes active org validity).
    api
      .get<MeResponse>("/auth/me")
      .then((me) => {
        useAuthStore.getState().setMe(me.user, me.memberships);
      })
      .catch(() => {
        // api wrapper already logged out on terminal auth failure.
      });
  }, [hydrated, tokens, router, pathname]);

  if (!hydrated || !authed) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-3">
        <LogoMark className="h-10 w-10 animate-pulse" />
        <p className="text-sm text-muted-foreground">Loading NEXUS…</p>
      </div>
    );
  }

  return <>{children}</>;
}

/** Inverse guard for /login and /register — bounce authenticated users to the app. */
export function GuestGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const tokens = useAuthStore((s) => s.tokens);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    const unsub = useAuthStore.persist.onFinishHydration(() => setHydrated(true));
    if (useAuthStore.persist.hasHydrated()) setHydrated(true);
    return () => unsub();
  }, []);

  useEffect(() => {
    if (hydrated && tokens) {
      router.replace("/dashboard");
    }
  }, [hydrated, tokens, router]);

  if (!hydrated) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-3">
        <LogoMark className="h-10 w-10 animate-pulse" />
        <p className="text-sm text-muted-foreground">Loading NEXUS…</p>
      </div>
    );
  }

  if (tokens) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-3">
        <LogoMark className="h-10 w-10 animate-pulse" />
        <p className="text-sm text-muted-foreground">Redirecting…</p>
      </div>
    );
  }

  return <>{children}</>;
}
