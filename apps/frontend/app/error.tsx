"use client";

import { useEffect } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Could report to an error tracker here.
    void error;
  }, [error]);

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-5 px-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-destructive/15">
        <AlertTriangle className="h-6 w-6 text-destructive" aria-hidden="true" />
      </div>
      <div className="space-y-1.5">
        <h1 className="text-xl font-semibold">Something went wrong</h1>
        <p className="max-w-md text-sm text-muted-foreground">
          An unexpected error occurred while rendering this page. Try again, and if the problem
          persists check the API health under Settings.
        </p>
        {error.digest && (
          <p className="font-mono text-xs text-muted-foreground">ref: {error.digest}</p>
        )}
      </div>
      <Button variant="gradient" onClick={reset}>
        <RotateCcw className="h-4 w-4" />
        Try again
      </Button>
    </main>
  );
}
