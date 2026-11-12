"use client";

import { useCallback, useEffect, useState } from "react";
import { useTheme } from "next-themes";
import { Activity, CheckCircle2, Info, Loader2, Monitor, RefreshCw, User, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Separator } from "@/components/ui/separator";
import { PageHeader } from "@/components/page-header";
import { RoleBadge } from "@/components/status-badge";
import { useAuthStore, useActiveMembership } from "@/stores/auth";
import { API_BASE_URL, api, getErrorMessage } from "@/lib/api";
import { wsBaseUrl, APP_VERSION } from "@/lib/constants";
import { formatDate, hueFromString, initials } from "@/lib/utils";

type ReadyzResponse = {
  status: string;
  checks: Record<string, boolean>;
};

function HealthCard() {
  const [health, setHealth] = useState<ReadyzResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.get<ReadyzResponse>("/readyz");
      setHealth(data);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">Service health</p>
        <Button variant="outline" size="sm" onClick={() => void check()} disabled={loading}>
          <RefreshCw className={"h-3.5 w-3.5" + (loading ? " animate-spin" : "")} />
          Check now
        </Button>
      </div>
      {loading && !health && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Checking services…
        </p>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {health && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {Object.entries(health.checks).map(([name, ok]) => (
            <div
              key={name}
              className={
                "flex items-center gap-2 rounded-lg border px-3 py-2 text-sm " +
                (ok
                  ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-600 dark:text-emerald-400"
                  : "border-red-500/30 bg-red-500/5 text-red-600 dark:text-red-400")
              }
            >
              {ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <XCircle className="h-4 w-4 shrink-0" />
              )}
              <span className="font-medium capitalize">{name}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function SettingsPage() {
  const user = useAuthStore((s) => s.user);
  const membership = useActiveMembership();
  const { theme, setTheme } = useTheme();

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6">
      <PageHeader
        title="Settings"
        description="Your profile, appearance, and API connection details."
      />

      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <User className="h-4 w-4 text-indigo-500" />
              Profile
            </CardTitle>
            <CardDescription>Managed by your administrator via the platform.</CardDescription>
          </CardHeader>
          <CardContent className="flex items-center gap-4">
            <Avatar className="h-12 w-12">
              <AvatarFallback
                className="text-sm"
                style={{
                  backgroundColor: user ? `hsl(${hueFromString(user.email)} 55% 88%)` : undefined,
                  color: user ? `hsl(${hueFromString(user.email)} 45% 30%)` : undefined,
                }}
              >
                {initials(user?.full_name || user?.email)}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{user?.full_name ?? "—"}</p>
              <p className="truncate text-sm text-muted-foreground">{user?.email}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <RoleBadge
                  role={user?.is_platform_admin ? "platform_admin" : (membership?.role ?? "member")}
                />
                {membership && (
                  <Badge variant="muted">
                    {membership.organization.name} · {membership.organization.type}
                  </Badge>
                )}
                {user?.created_at && (
                  <Badge variant="muted">Joined {formatDate(user.created_at)}</Badge>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Monitor className="h-4 w-4 text-indigo-500" />
              Appearance
            </CardTitle>
            <CardDescription>Choose how NEXUS looks on this device.</CardDescription>
          </CardHeader>
          <CardContent>
            <Label className="mb-2 block text-xs">Theme</Label>
            <div className="flex gap-2" role="radiogroup" aria-label="Theme">
              {(["light", "dark", "system"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={(theme ?? "system") === value}
                  onClick={() => setTheme(value)}
                  className={
                    "flex-1 rounded-lg border px-3 py-2.5 text-sm font-medium capitalize transition-colors " +
                    ((theme ?? "system") === value
                      ? "border-indigo-500/50 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"
                      : "border-border hover:bg-accent")
                  }
                >
                  {value}
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              Dark mode is the flagship experience — light mode is fully supported too.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Info className="h-4 w-4 text-indigo-500" />
              API connection
            </CardTitle>
            <CardDescription>
              REST and WebSocket endpoints this client talks to (through the nginx proxy).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  REST base
                </p>
                <p className="truncate font-mono text-sm">{API_BASE_URL}</p>
              </div>
              <Badge variant="muted">/api/v1</Badge>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  WebSocket base
                </p>
                <p className="truncate font-mono text-sm">{wsBaseUrl() || "—"}</p>
              </div>
              <Badge variant="muted">/ws</Badge>
            </div>
            <Separator />
            <HealthCard />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">About</CardTitle>
          </CardHeader>
          <CardContent className="flex items-center justify-between">
            <div>
              <p className="font-semibold">NEXUS Knowledge Assistant</p>
              <p className="text-sm text-muted-foreground">
                Grounded answers, agentic retrieval, full execution traces.
              </p>
            </div>
            <Badge variant="violet">v{APP_VERSION}</Badge>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
