"use client";

import * as React from "react";
import { ArrowUp, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type ComposerProps = {
  onSend: (content: string) => void;
  onCancel?: () => void;
  running?: boolean;
  disabled?: boolean;
  disabledHint?: string;
  placeholder?: string;
  className?: string;
};

export function Composer({
  onSend,
  onCancel,
  running = false,
  disabled = false,
  disabledHint,
  placeholder = "Ask anything about your knowledge bases…",
  className,
}: ComposerProps) {
  const [value, setValue] = React.useState("");
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);

  const resize = React.useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, []);

  React.useEffect(() => {
    resize();
  }, [value, resize]);

  function submit() {
    const content = value.trim();
    if (!content || disabled || running) return;
    setValue("");
    onSend(content);
  }

  return (
    <div className={cn("border-t border-border bg-background/80 px-4 py-3 backdrop-blur", className)}>
      <div className="mx-auto max-w-3xl">
        {disabled && disabledHint && (
          <p className="mb-2 text-center text-xs text-muted-foreground">{disabledHint}</p>
        )}
        <div
          className={cn(
            "flex items-end gap-2 rounded-xl border border-border bg-card p-2 shadow-sm transition-colors focus-within:ring-2 focus-within:ring-ring",
            running && "opacity-90",
          )}
        >
          <textarea
            ref={textareaRef}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            rows={1}
            placeholder={placeholder}
            disabled={disabled || running}
            className="max-h-[200px] min-h-[38px] w-full resize-none bg-transparent px-2 py-2 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60"
            aria-label="Message"
          />
          {running && onCancel ? (
            <Button
              variant="destructive"
              size="icon"
              onClick={onCancel}
              aria-label="Stop generating"
              title="Stop generating"
            >
              <Square className="h-4 w-4" />
            </Button>
          ) : (
            <Button
              variant="gradient"
              size="icon"
              onClick={submit}
              disabled={disabled || !value.trim() || running}
              aria-label="Send message"
              title="Send message (Enter)"
            >
              <ArrowUp className="h-4 w-4" />
            </Button>
          )}
        </div>
        <p className="mt-1.5 text-center text-[11px] text-muted-foreground">
          <kbd className="rounded border border-border bg-muted px-1 py-0.5 font-mono text-[10px]">Enter</kbd>{" "}
          to send ·{" "}
          <kbd className="rounded border border-border bg-muted px-1 py-0.5 font-mono text-[10px]">
            Shift+Enter
          </kbd>{" "}
          for a new line
        </p>
      </div>
    </div>
  );
}
