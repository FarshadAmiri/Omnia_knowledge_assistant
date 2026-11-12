"use client";

import * as React from "react";
import { memo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { Check, Copy } from "lucide-react";
import { cn } from "@/lib/utils";

function extractText(node: React.ReactNode): string {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (node && typeof node === "object" && "props" in node) {
    const props = (node as { props?: { children?: React.ReactNode } }).props;
    return extractText(props?.children);
  }
  return "";
}

function CodeHeader({ code, language }: { code: string; language: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center justify-between rounded-t-lg border border-border border-b-transparent bg-muted/60 px-3 py-1.5">
      <span className="font-mono text-[11px] uppercase tracking-wide text-muted-foreground">
        {language || "text"}
      </span>
      <button
        type="button"
        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        onClick={() => {
          void navigator.clipboard.writeText(code).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

type CodeProps = React.HTMLAttributes<HTMLElement> & { node?: unknown };

function InlineCode({ className, children, ...props }: CodeProps) {
  return (
    <code className={cn("rounded bg-muted px-1.5 py-0.5 font-mono text-[0.85em]", className)} {...props}>
      {children}
    </code>
  );
}

function MarkdownImpl({
  content,
  className,
  citationRenderer,
}: {
  content: string;
  className?: string;
  /** Optional: transform string segments to React nodes (used for citation chips). */
  citationRenderer?: ((text: string) => React.ReactNode) | null;
}) {
  return (
    <div className={cn("markdown-body", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeHighlight]}
        components={{
          code({ className: cls, children, ...props }) {
            const match = /language-(\w+)/.exec(cls ?? "");
            const isBlock = Boolean(match) || String(children).includes("\n");
            if (!isBlock) {
              return (
                <InlineCode className={cls} {...props}>
                  {children}
                </InlineCode>
              );
            }
            const text = extractText(children).replace(/\n$/, "");
            return (
              <div className="my-3 overflow-hidden rounded-lg">
                <CodeHeader code={text} language={match?.[1] ?? ""} />
                <pre className="hljs-pre rounded-b-lg border border-border bg-muted/30 p-3 text-sm">
                  <code className={cn("font-mono", cls)} {...props}>
                    {children}
                  </code>
                </pre>
              </div>
            );
          },
          pre({ children }) {
            return <>{children}</>;
          },
          a({ href, children, ...props }) {
            return (
              <a
                href={href}
                target="_blank"
                rel="noreferrer noopener"
                className="text-indigo-500 underline-offset-2 hover:underline dark:text-indigo-400"
                {...props}
              >
                {children}
              </a>
            );
          },
          table({ children }) {
            return (
              <div className="my-3 overflow-x-auto rounded-lg border border-border">
                <table className="w-full border-collapse text-sm">{children}</table>
              </div>
            );
          },
          ...(citationRenderer
            ? {
                p: ({ children }: { children?: React.ReactNode; node?: unknown }) => (
                  <p>{transformChildren(children, citationRenderer)}</p>
                ),
                li: ({ children }: { children?: React.ReactNode; node?: unknown }) => (
                  <li>{transformChildren(children, citationRenderer)}</li>
                ),
                td: ({ children }: { children?: React.ReactNode; node?: unknown }) => (
                  <td>{transformChildren(children, citationRenderer)}</td>
                ),
              }
            : {}),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

/**
 * Recursively transforms string nodes in rendered markdown children,
 * passing strings through `render` and rebuilding parent elements.
 */
function transformChildren(
  children: React.ReactNode,
  render: (text: string) => React.ReactNode,
): React.ReactNode {
  if (typeof children === "string") return render(children);
  if (Array.isArray(children)) {
    return children.map((child, i) => (
      <FragmentedTransform key={i} node={child} render={render} />
    ));
  }
  return children;
}

function FragmentedTransform({
  node,
  render,
}: {
  node: React.ReactNode;
  render: (text: string) => React.ReactNode;
}) {
  const transformed = transformChildren(node, render);
  if (
    transformed !== node &&
    node &&
    typeof node === "object" &&
    "props" in node &&
    React.isValidElement(node)
  ) {
    const element = node as React.ReactElement<{ children?: React.ReactNode }>;
    return React.cloneElement(element, undefined, transformed);
  }
  return transformed;
}

export const Markdown = memo(MarkdownImpl);
