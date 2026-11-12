"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  Bot,
  LayoutDashboard,
  LibraryBig,
  MessagesSquare,
  Settings,
  ShieldCheck,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { NAV_ITEMS } from "@/lib/constants";
import { useIsActiveAdmin } from "@/stores/auth";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const ICONS: Record<string, LucideIcon> = {
  LayoutDashboard,
  MessagesSquare,
  LibraryBig,
  Bot,
  Workflow,
  BarChart3,
  ShieldCheck,
  Settings,
};

export function SidebarNav({ collapsed }: { collapsed: boolean }) {
  const pathname = usePathname();
  const isAdmin = useIsActiveAdmin();

  const items = NAV_ITEMS.filter((item) => !item.adminOnly || isAdmin);

  return (
    <nav className="flex flex-1 flex-col gap-1 px-2 py-2">
      {items.map((item) => {
        const Icon = ICONS[item.icon] ?? LayoutDashboard;
        const active =
          pathname === item.href ||
          (item.href !== "/dashboard" && pathname.startsWith(`${item.href}/`)) ||
          (item.href === "/chat" && pathname.startsWith("/chat"));
        const link = (
          <Link
            href={item.href}
            className={cn(
              "group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
              active
                ? "bg-gradient-to-r from-indigo-500/15 to-violet-500/10 text-foreground ring-1 ring-inset ring-indigo-500/25"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
              collapsed && "justify-center px-2",
            )}
          >
            <Icon
              className={cn(
                "h-5 w-5 shrink-0",
                active ? "text-indigo-500 dark:text-indigo-400" : "",
              )}
              aria-hidden="true"
            />
            {!collapsed && <span className="truncate">{item.label}</span>}
          </Link>
        );
        if (collapsed) {
          return (
            <Tooltip key={item.href}>
              <TooltipTrigger asChild>{link}</TooltipTrigger>
              <TooltipContent side="right">{item.label}</TooltipContent>
            </Tooltip>
          );
        }
        return <div key={item.href}>{link}</div>;
      })}
    </nav>
  );
}
