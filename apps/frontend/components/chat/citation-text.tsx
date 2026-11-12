"use client";

import * as React from "react";
import type { Citation } from "@/types/api";
import { cn } from "@/lib/utils";

export function CitationChip({
  index,
  onClick,
  className,
}: {
  index: number;
  onClick?: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="View source"
      className={cn(
        "mx-0.5 inline-flex h-5 w-5 translate-y-[-2px] items-center justify-center rounded-full border border-indigo-500/40 bg-indigo-500/10 align-super text-[10px] font-semibold text-indigo-600 transition-colors hover:bg-indigo-500 hover:text-white dark:text-indigo-300",
        className,
      )}
      aria-label={`Citation ${index}`}
    >
      {index}
    </button>
  );
}

/**
 * Splits text on `[n]` citation markers and replaces resolvable ones
 * with clickable superscript chips.
 */
export function renderCitationText(
  text: string,
  citations: Citation[],
  onOpen: (citation: Citation) => void,
): React.ReactNode {
  const parts = text.split(/(\[\d+\])/g);
  if (parts.length === 1) return text;
  return parts.map((part, i) => {
    const match = /^\[(\d+)\]$/.exec(part);
    if (!match) return part;
    const index = Number(match[1]);
    const citation = citations.find((c) => c.index === index);
    if (!citation) return part;
    return <CitationChip key={`${index}-${i}`} index={index} onClick={() => onOpen(citation)} />;
  });
}
