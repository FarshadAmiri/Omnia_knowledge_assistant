"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { qk } from "@/lib/keys";
import type { AnalyticsOverview, DailyUsage } from "@/types/api";

export function useAnalyticsOverview() {
  return useQuery({
    queryKey: qk.analyticsOverview,
    queryFn: ({ signal }) => api.get<AnalyticsOverview>("/analytics/overview", undefined, signal),
    staleTime: 15_000,
  });
}

export function useAnalyticsUsage(days = 30) {
  return useQuery({
    queryKey: qk.analyticsUsage(days),
    queryFn: ({ signal }) => api.get<DailyUsage[]>("/analytics/usage", { days }, signal),
    staleTime: 15_000,
  });
}
