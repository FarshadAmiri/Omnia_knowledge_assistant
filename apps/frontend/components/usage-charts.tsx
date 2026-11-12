"use client";

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip as ReTooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { DailyUsage } from "@/types/api";
import { formatNumber } from "@/lib/utils";

const AXIS_STYLE = { fontSize: 11, fill: "hsl(var(--muted-foreground))" } as const;

function ChartTooltip({
  active,
  payload,
  label,
  valueFormatter,
}: {
  active?: boolean;
  payload?: { name?: string; value?: number | string; color?: string }[];
  label?: string | number;
  valueFormatter?: (value: number) => string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2 shadow-md">
      <p className="mb-1 text-xs font-medium text-muted-foreground">{label}</p>
      {payload.map((entry, i) => (
        <p key={i} className="flex items-center gap-1.5 text-xs">
          <span
            className="inline-block h-2 w-2 rounded-full"
            style={{ backgroundColor: entry.color ?? "hsl(var(--chart-1))" }}
          />
          <span className="text-muted-foreground">{entry.name}</span>
          <span className="ml-auto font-medium tabular-nums">
            {typeof entry.value === "number" && valueFormatter
              ? valueFormatter(entry.value)
              : String(entry.value ?? "—")}
          </span>
        </p>
      ))}
    </div>
  );
}

export function DailyUsageAreaChart({ data, height = 240 }: { data: DailyUsage[]; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id="usage-executions" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="hsl(var(--chart-1))" stopOpacity={0.35} />
            <stop offset="95%" stopColor="hsl(var(--chart-1))" stopOpacity={0} />
          </linearGradient>
          <linearGradient id="usage-tokens" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="hsl(var(--chart-2))" stopOpacity={0.3} />
            <stop offset="95%" stopColor="hsl(var(--chart-2))" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
        <XAxis dataKey="date" tick={AXIS_STYLE} tickLine={false} axisLine={false} minTickGap={32} />
        <YAxis tick={AXIS_STYLE} tickLine={false} axisLine={false} width={44} />
        <ReTooltip content={<ChartTooltip valueFormatter={(v) => formatNumber(v)} />} />
        <Area
          type="monotone"
          dataKey="executions"
          name="Executions"
          stroke="hsl(var(--chart-1))"
          strokeWidth={2}
          fill="url(#usage-executions)"
        />
        <Area
          type="monotone"
          dataKey="tokens"
          name="Tokens"
          stroke="hsl(var(--chart-2))"
          strokeWidth={2}
          fill="url(#usage-tokens)"
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function ExecutionsByStatusBarChart({
  data,
  height = 200,
}: {
  data: { status: string; count: number }[];
  height?: number;
}) {
  const colors: Record<string, string> = {
    completed: "hsl(var(--chart-1))",
    running: "hsl(var(--chart-2))",
    queued: "hsl(var(--chart-3))",
    failed: "hsl(var(--chart-4))",
    cancelled: "hsl(var(--chart-5))",
  };
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
        <XAxis
          dataKey="status"
          tick={AXIS_STYLE}
          tickLine={false}
          axisLine={false}
          tickFormatter={(v: string) => v.charAt(0).toUpperCase() + v.slice(1)}
        />
        <YAxis tick={AXIS_STYLE} tickLine={false} axisLine={false} width={44} allowDecimals={false} />
        <ReTooltip content={<ChartTooltip />} cursor={{ fill: "hsl(var(--muted))", opacity: 0.4 }} />
        <Bar dataKey="count" name="Executions" radius={[6, 6, 0, 0]} maxBarSize={48}>
          {data.map((entry) => (
            <Cell
              key={entry.status}
              fill={colors[entry.status] ?? "hsl(var(--chart-1))"}
            />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export function TopKbBarChart({
  data,
  height = 240,
}: {
  data: { name: string; queries: number }[];
  height?: number;
}) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
        <XAxis type="number" tick={AXIS_STYLE} tickLine={false} axisLine={false} allowDecimals={false} />
        <YAxis
          type="category"
          dataKey="name"
          tick={AXIS_STYLE}
          tickLine={false}
          axisLine={false}
          width={140}
        />
        <ReTooltip content={<ChartTooltip />} cursor={{ fill: "hsl(var(--muted))", opacity: 0.4 }} />
        <Bar dataKey="queries" name="Queries" fill="hsl(var(--chart-1))" radius={[0, 6, 6, 0]} maxBarSize={20} />
      </BarChart>
    </ResponsiveContainer>
  );
}
