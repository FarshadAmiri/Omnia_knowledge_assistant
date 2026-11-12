import type { LucideIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

type StatCardProps = {
  label: string;
  value: string | number | null | undefined;
  icon: LucideIcon;
  hint?: string;
  accent?: "indigo" | "violet" | "emerald" | "amber" | "sky";
  loading?: boolean;
};

const accentClasses: Record<NonNullable<StatCardProps["accent"]>, string> = {
  indigo: "from-indigo-500/15 to-indigo-500/5 text-indigo-500 dark:text-indigo-400",
  violet: "from-violet-500/15 to-violet-500/5 text-violet-500 dark:text-violet-400",
  emerald: "from-emerald-500/15 to-emerald-500/5 text-emerald-500 dark:text-emerald-400",
  amber: "from-amber-500/15 to-amber-500/5 text-amber-500 dark:text-amber-400",
  sky: "from-sky-500/15 to-sky-500/5 text-sky-500 dark:text-sky-400",
};

export function StatCard({ label, value, icon: Icon, hint, accent = "indigo", loading }: StatCardProps) {
  return (
    <Card>
      <CardContent className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
            {loading ? (
              <Skeleton className="mt-2 h-7 w-16" />
            ) : (
              <p className="mt-1 truncate text-2xl font-semibold tabular-nums tracking-tight">
                {value ?? "—"}
              </p>
            )}
            {hint && !loading && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
          </div>
          <div
            className={cn(
              "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br ring-1 ring-inset ring-black/5 dark:ring-white/10",
              accentClasses[accent],
            )}
          >
            <Icon className="h-5 w-5" aria-hidden="true" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
