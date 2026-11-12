"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { qk } from "@/lib/keys";
import type { Tool } from "@/types/api";

export function useTools() {
  return useQuery({
    queryKey: qk.tools,
    queryFn: ({ signal }) => api.get<Tool[]>("/tools", undefined, signal),
    staleTime: 60_000,
  });
}
