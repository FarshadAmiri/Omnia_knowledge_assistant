"use client";

import Link from "next/link";
import { FileText, Hash } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import type { Citation, ExecutionSource } from "@/types/api";
import { formatPercent, shortId } from "@/lib/utils";

type SourceDrawerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  citation: Citation | null;
  sources?: ExecutionSource[];
  /** All citations, to allow jumping between them. */
  citations?: Citation[];
};

export function SourceDrawer({ open, onOpenChange, citation, sources, citations }: SourceDrawerProps) {
  const matchingSource = citation
    ? sources?.find((s) => s.chunk_id === citation.chunk_id) ?? null
    : null;
  const score = citation?.score ?? matchingSource?.retrieval_score ?? null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 sm:max-w-md">
        <SheetHeader className="px-5 pb-4 pt-6">
          <SheetTitle className="flex items-center gap-2 text-base">
            <FileText className="h-4 w-4 text-indigo-500" />
            {citation?.document_filename ?? "Source"}
          </SheetTitle>
          <SheetDescription className="flex items-center gap-2 text-xs">
            {citation?.page_number != null && (
              <span className="inline-flex items-center gap-1">
                <Hash className="h-3 w-3" />
                Page {citation.page_number}
              </span>
            )}
            {score !== null && <Badge variant="indigo">{formatPercent(score)} match</Badge>}
          </SheetDescription>
        </SheetHeader>
        <Separator />
        {citations && citations.length > 1 && (
          <div className="flex flex-wrap gap-1.5 border-b border-border px-5 py-3">
            {citations.map((c) => (
              <button
                key={c.index}
                type="button"
                onClick={() => onOpenChange(true)}
                className={
                  "rounded-md border px-2 py-1 text-xs transition-colors " +
                  (citation && c.index === citation.index
                    ? "border-indigo-500/50 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"
                    : "border-border text-muted-foreground hover:bg-accent hover:text-foreground")
                }
                title={c.document_filename}
              >
                [{c.index}] {c.document_filename}
                {c.page_number != null ? ` · p.${c.page_number}` : ""}
              </button>
            ))}
          </div>
        )}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {citation ? (
            <>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Excerpt
              </p>
              <blockquote className="whitespace-pre-wrap rounded-lg border border-border bg-muted/30 p-3 text-sm leading-relaxed">
                {citation.excerpt}
              </blockquote>
              {citation.type === "web" && citation.url ? (
                <p className="mt-4 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="min-w-0 truncate font-mono" title={citation.url}>
                    {citation.url}
                  </span>
                  <Badge variant="info">Web</Badge>
                </p>
              ) : (
                <div className="mt-4 space-y-1.5 text-xs text-muted-foreground">
                  <p className="flex items-center justify-between">
                    <span>Knowledge base</span>
                    <span className="font-mono">{shortId(citation.knowledge_base_id)}</span>
                  </p>
                  <p className="flex items-center justify-between">
                    <span>Document ID</span>
                    <span className="font-mono">{shortId(citation.document_id)}</span>
                  </p>
                  <p className="flex items-center justify-between">
                    <span>Chunk ID</span>
                    <span className="font-mono">{shortId(citation.chunk_id)}</span>
                  </p>
                </div>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">No source selected.</p>
          )}
        </div>
        {citation && (
          <div className="border-t border-border p-4">
            {citation.type === "web" && citation.url ? (
              <Button asChild variant="outline" className="w-full">
                <a href={citation.url} target="_blank" rel="noreferrer noopener">
                  Open source
                </a>
              </Button>
            ) : (
              <Button asChild variant="outline" className="w-full">
                <Link href={`/knowledge/${citation.knowledge_base_id}`}>Open knowledge base</Link>
              </Button>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
