import Link from "next/link";
import { Database, MessagesSquare, ShieldCheck, Workflow } from "lucide-react";
import { LogoWordmark } from "@/components/logo";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-6 text-center">
      <LogoWordmark />
      <div className="space-y-2">
        <p className="text-6xl font-bold text-gradient">404</p>
        <h1 className="text-xl font-semibold">Page not found</h1>
        <p className="max-w-sm text-sm text-muted-foreground">
          The page you are looking for does not exist or has been moved.
        </p>
      </div>
      <Link
        href="/dashboard"
        className="rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:from-indigo-500 hover:to-violet-500"
      >
        Back to dashboard
      </Link>
      <div className="mt-6 grid grid-cols-2 gap-3 text-xs text-muted-foreground sm:grid-cols-4">
        {[
          { icon: Database, label: "Knowledge bases", href: "/knowledge" },
          { icon: MessagesSquare, label: "Chat", href: "/chat" },
          { icon: Workflow, label: "Executions", href: "/executions" },
          { icon: ShieldCheck, label: "Admin", href: "/admin" },
        ].map((item) => (
          <Link
            key={item.label}
            href={item.href}
            className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 transition-colors hover:bg-accent"
          >
            <item.icon className="h-3.5 w-3.5" />
            {item.label}
          </Link>
        ))}
      </div>
    </main>
  );
}
