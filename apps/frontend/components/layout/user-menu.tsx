"use client";

import { useRouter } from "next/navigation";
import { LogOut, Settings, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { useAuthStore } from "@/stores/auth";
import { api, getErrorMessage } from "@/lib/api";
import { hueFromString, initials } from "@/lib/utils";

export function UserMenu() {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);

  async function handleLogout() {
    const tokens = useAuthStore.getState().tokens;
    try {
      if (tokens) {
        await api.post("/auth/logout", { refresh_token: tokens.refresh_token });
      }
    } catch (error) {
      // Logout endpoint failure should not block local sign-out.
      toast.warning("Server logout failed", { description: getErrorMessage(error) });
    }
    useAuthStore.getState().logout();
    router.replace("/login");
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="h-9 gap-2 px-1.5 font-normal">
          <Avatar className="h-7 w-7">
            <AvatarFallback
              className="text-[11px]"
              style={{
                backgroundColor: user
                  ? `hsl(${hueFromString(user.email)} 60% 88%)`
                  : undefined,
                color: user ? `hsl(${hueFromString(user.email)} 45% 30%)` : undefined,
              }}
            >
              {initials(user?.full_name ?? user?.email)}
            </AvatarFallback>
          </Avatar>
          <span className="hidden max-w-[140px] truncate text-sm font-medium sm:block">
            {user?.full_name || user?.email || "Account"}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="font-normal">
          <p className="truncate text-sm font-medium">{user?.full_name ?? "User"}</p>
          <p className="truncate text-xs text-muted-foreground">{user?.email}</p>
          {user?.is_platform_admin && (
            <p className="mt-1 inline-flex items-center gap-1 text-xs text-violet-500 dark:text-violet-400">
              <ShieldCheck className="h-3 w-3" /> Platform admin
            </p>
          )}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => router.push("/settings")}>
            <Settings className="h-4 w-4" />
            Settings
          </DropdownMenuItem>
          <DropdownMenuItem destructive onSelect={() => void handleLogout()}>
            <LogOut className="h-4 w-4" />
            Log out
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
