import os
os.chdir("D:/Git_repos/Omnia_knowledge_asisstant/apps/frontend")

# ============ 1. types: membership profile + confidence ============
src = open("types/api.ts", encoding="utf-8").read()
old = "export type Membership = {\n  organization: Organization;\n  role: string;\n};"
new = """export type Membership = {
  organization: Organization;
  role: string;
  job_title?: string | null;
  responsibilities?: string | null;
};"""
assert old in src, "Membership type"
src = src.replace(old, new)

# validation event gains confidence
old = "export type ExecutionEvent = {"
new = """export type ResponseConfidence = {
  score: number;
  level: "low" | "medium" | "high";
  basis: {
    citation_coverage: number;
    evidence_sufficient: boolean;
    evidence_chunks: number;
  };
};

export type ExecutionEvent = {"""
assert old in src, "ExecutionEvent anchor"
src = src.replace(old, new)
open("types/api.ts", "w", encoding="utf-8", newline="\n").write(src)
print("1. types")

# ============ 2. rich citation chips under completed answers ============
src = open("components/chat/message-bubble.tsx", encoding="utf-8").read()

# import sources hook + icon
src = src.replace(
    'import { CitationChip, renderCitationText } from "@/components/chat/citation-text";',
    'import { CitationChip, renderCitationText } from "@/components/chat/citation-text";\nimport { useExecutionSources } from "@/hooks/use-executions";')

# add SourceCitationChips component after imports (before AssistantMessage)
anchor = "export type OpenSourceHandler = (citation: Citation, all: Citation[]) => void;"
assert anchor in src, "handler type anchor"
chip_component = anchor + """

/**
 * Rich citation chips under a completed answer: document name + page.
 * Data source: execution sources (GET /executions/{id}/sources), fetched
 * lazily when the persisted message carries no inline citations.
 */
function SourceCitationChips({
  executionId,
  inlineCitations,
  onOpenSource,
}: {
  executionId: string;
  inlineCitations: Citation[];
  onOpenSource: OpenSourceHandler;
}) {
  const sourcesQuery = useExecutionSources(executionId, inlineCitations.length === 0);
  const sources = sourcesQuery.data ?? [];
  const shown = inlineCitations.length > 0
    ? inlineCitations
    : sources.map((s, i) => ({
        index: i + 1,
        document_id: s.document_id,
        chunk_id: s.chunk_id,
        knowledge_base_id: "",
        document_filename: s.document_filename,
        page_number: s.page_number,
        excerpt: s.excerpt,
        score: s.retrieval_score,
      }));

  if (shown.length === 0) return null;

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] font-medium text-muted-foreground">Citations:</span>
      {shown.map((c) => (
        <button
          key={`${c.index}-${c.chunk_id || c.document_filename}`}
          type="button"
          onClick={() => onOpenSource(c, shown)}
          title={`${c.document_filename}${c.page_number ? ` — page ${c.page_number}` : ""}`}
          className="inline-flex h-6 max-w-[260px] items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-500/5 px-1.5 text-[11px] text-indigo-600 transition-colors hover:bg-indigo-500/15 dark:text-indigo-300"
        >
          <span className="font-semibold">[{c.index}]</span>
          <span className="truncate">{c.document_filename}</span>
          {c.page_number != null && (
            <span className="text-muted-foreground">· p.{c.page_number}</span>
          )}
        </button>
      ))}
    </div>
  );
}"""
src = src.replace(anchor, chip_component, 1)

# replace the old index-only chips block in AssistantMessage with the rich one
old_chips = """        {message.citations.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground">Sources:</span>
            {message.citations.map((c) => (
              <CitationChip
                key={c.index}
                index={c.index}
                onClick={() => onOpenSource(c, message.citations)}
              />
            ))}
          </div>
        )}"""
new_chips = """        {executionId && (
          <SourceCitationChips
            executionId={executionId}
            inlineCitations={message.citations}
            onOpenSource={onOpenSource}
          />
        )}"""
assert old_chips in src, "old chips block"
src = src.replace(old_chips, new_chips)
open("components/chat/message-bubble.tsx", "w", encoding="utf-8", newline="\n").write(src)
print("2. rich citation chips")

# ============ 3. confidence display in trace modal ============
src = open("components/chat/trace-modal.tsx", encoding="utf-8").read()
old = """      {validation && ("""
# find the Validation section rendering; add confidence badges inside it
import re
m = re.search(r"\{validation && \(([\s\S]*?)\)\}\n", src)
assert m, "validation section"
block = m.group(0)
if "confidence" not in block:
    insert_after = '<p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">'
    # insert confidence banner right after the Validation section header div opens; find the header
    conf_block = """      {validation && validation.confidence != null && (
        <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Response confidence
            </p>
            <Badge variant={validation.confidence_level === "high" ? "success" : validation.confidence_level === "medium" ? "info" : "muted"}>
              {validation.confidence_level} · {Math.round(validation.confidence * 100)}%
            </Badge>
          </div>
          {validation.confidence_basis && (
            <p className="mt-1 text-[11px] text-muted-foreground">
              Based on citation coverage ({Math.round((validation.confidence_basis.citation_coverage ?? 0) * 100)}%),
              {" "}{validation.confidence_basis.evidence_chunks} evidence chunk(s),
              {" "}sufficiency: {validation.confidence_basis.evidence_sufficient ? "yes" : "partial"}.
            </p>
          )}
        </div>
      )}
      {validation && ("""
    src = src.replace(block[:30] + "validation && (", (block[:30] + "validation && ("), 1)
    # place the confidence banner immediately before the existing {validation && ...} block
    idx = src.index("{validation && (")
    src = src[:idx] + conf_block.split("{validation && (", 1)[0] + src[idx:]
open("components/chat/trace-modal.tsx", "w", encoding="utf-8", newline="\n").write(src)
print("3. confidence banner in trace modal")

# ============ 4. users-tab: responsibilities editor ============
src = open("components/admin/users-tab.tsx", encoding="utf-8").read()
# extend the set-role dialog with job_title + responsibilities fields
# find the SetOrgRole dialog usage
import re
m = re.search(r"function \w*RoleDialog[\s\S]{0,80}", src)
print("4. users-tab role dialog:", m.group(0) if m else "searching…")
