"use client";

import { usePathname } from "next/navigation";
import { Menu, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { LogoMark, LogoWordmark } from "@/components/logo";
import { SidebarNav } from "@/components/layout/sidebar-nav";
import { OrgSwitcher } from "@/components/layout/org-switcher";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { UserMenu } from "@/components/layout/user-menu";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useUiStore } from "@/stores/ui";
import { pageTitleForPath } from "@/lib/constants";

function MobileSidebar({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="left" className="w-72 p-0" hideClose>
        <SheetTitle className="sr-only">Navigation</SheetTitle>
        <div className="flex h-full flex-col">
          <div className="flex h-14 items-center px-4">
            <Link href="/dashboard" onClick={() => onOpenChange(false)}>
              <LogoWordmark />
            </Link>
          </div>
          <Separator />
          <div className="flex-1 overflow-y-auto py-1">
            <SidebarNav collapsed={false} />
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex h-dvh overflow-hidden bg-background">
        {/* Desktop sidebar */}
        <aside
          className={`hidden shrink-0 flex-col border-r border-sidebar-border bg-sidebar transition-[width] duration-200 lg:flex ${
            collapsed ? "w-16" : "w-64"
          }`}
        >
          <div
            className={`flex h-14 items-center border-b border-sidebar-border px-3 ${
              collapsed ? "justify-center" : ""
            }`}
          >
            <Link href="/dashboard" className="flex items-center overflow-hidden">
              {collapsed ? (
                <span className="flex h-7 w-7 items-center justify-center">
                  <LogoMark />
                </span>
              ) : (
                <LogoWordmark />
              )}
            </Link>
          </div>
          <SidebarNav collapsed={collapsed} />
          <div className="border-t border-sidebar-border p-2">
            <Button
              variant="ghost"
              className={`w-full justify-start gap-3 px-3 text-muted-foreground ${
                collapsed ? "justify-center px-2" : ""
              }`}
              onClick={toggleSidebar}
            >
              {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
              {!collapsed && <span className="text-sm">Collapse</span>}
            </Button>
          </div>
        </aside>

        {/* Main column */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-background/80 px-3 backdrop-blur sm:px-4">
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              aria-label="Open navigation"
              onClick={() => setMobileOpen(true)}
            >
              <Menu className="h-5 w-5" />
            </Button>
            <h2 className="truncate text-sm font-semibold sm:text-base">
              {pageTitleForPath(pathname)}
            </h2>
            <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
              <OrgSwitcher />
              <ThemeToggle />
              <UserMenu />
            </div>
          </header>
          <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
        </div>

        <MobileSidebar open={mobileOpen} onOpenChange={setMobileOpen} />
      </div>
    </TooltipProvider>
  );
}
