"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { Database, FileText, Loader2, Pin, RotateCcw, Save, SlidersHorizontal, Undo2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ErrorState } from "@/components/error-state";
import {
  useConfiguration,
  useConversation,
  useSaveConfiguration,
  useUpdateConversation,
} from "@/hooks/use-conversations";
import { useKnowledgeBases } from "@/hooks/use-knowledge-bases";
import { useUploadDocument } from "@/hooks/use-documents";
import {
  DEFAULT_CONFIGURATION,
  RESPONSE_STYLES,
  RETRIEVAL_MODES,
  withV2Defaults,
} from "@/lib/constants";
import { api } from "@/lib/api";
import { qk } from "@/lib/keys";
import type { ConversationConfig, Document, Paginated } from "@/types/api";
import { cn } from "@/lib/utils";

type ConfigState = {
  draft: ConversationConfig;
  baseline: ConversationConfig;
  version: number;
};

const PINNED_DOCS_PAGE_SIZE = 100;

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  onChange,
  format,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  format?: (value: number) => string;
  disabled?: boolean;
}) {
  return (
    <div className={cn("space-y-2", disabled && "opacity-60")}>
      <div className="flex items-center justify-between">
        <Label className="text-xs">{label}</Label>
        <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs tabular-nums">
          {format ? format(value) : value}
        </span>
      </div>
      <Slider
        value={[value]}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onValueChange={([v]) => onChange(v)}
      />
    </div>
  );
}

function SwitchRow({
  label,
  description,
  checked,
  onCheckedChange,
  disabled,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className={cn("flex items-start justify-between gap-3", disabled && "opacity-60")}>
      <div className="min-w-0">
        <Label className="text-xs">{label}</Label>
        {description && <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{description}</p>}
      </div>
      <Switch checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} />
    </div>
  );
}

/**
 * Multi-select of documents from the SELECTED knowledge bases (GET
 * /documents?kb_id= per KB via useQueries). Selection is stored in
 * retrieval.document_ids; pins belonging to deselected KBs are pruned.
 */
function PinnedDocumentsPicker({
  selectedKbIds,
  documentIds,
  onSetIds,
  resolveKbName,
}: {
  selectedKbIds: string[];
  documentIds: string[];
  onSetIds: (ids: string[]) => void;
  resolveKbName: (kbId: string) => string;
}) {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState("");

  const docQueries = useQueries({
    queries: selectedKbIds.map((kbId) => ({
      queryKey: qk.documents({ kb_id: kbId, page_size: PINNED_DOCS_PAGE_SIZE }),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.get<Paginated<Document>>("/documents", { kb_id: kbId, page_size: PINNED_DOCS_PAGE_SIZE }, signal),
      staleTime: 15_000,
    })),
    combine: (results) => ({
      pending: results.some((r) => r.isPending),
      error: results.find((r) => r.isError)?.error ?? null,
      documents: results.flatMap((r) => r.data?.items ?? []),
    }),
  });

  const grouped = useMemo(() => {
    const byKb = new Map<string, Document[]>();
    for (const doc of docQueries.documents) {
      const list = byKb.get(doc.knowledge_base_id) ?? [];
      list.push(doc);
      byKb.set(doc.knowledge_base_id, list);
    }
    return Array.from(byKb.entries()).map(([kbId, docs]) => ({ kbId, docs }));
  }, [docQueries.documents]);

  const filterQuery = filter.trim().toLowerCase();
  const filteredGrouped = useMemo(
    () =>
      filterQuery
        ? grouped
            .map((g) => ({ ...g, docs: g.docs.filter((d) => d.filename.toLowerCase().includes(filterQuery)) }))
            .filter((g) => g.docs.length > 0)
        : grouped,
    [grouped, filterQuery],
  );

  // Prune pins that no longer belong to any selected KB.
  const availableKey = docQueries.documents.map((d) => d.id).join(",");
  const pinnedKey = documentIds.join(",");
  useEffect(() => {
    if (docQueries.pending) return;
    const pinned = pinnedKey ? pinnedKey.split(",") : [];
    if (pinned.length === 0) return;
    const available = new Set(availableKey ? availableKey.split(",") : []);
    const next = pinned.filter((id) => available.has(id));
    if (next.length !== pinned.length) onSetIds(next);
  }, [availableKey, pinnedKey, docQueries.pending, onSetIds]);

  function toggleDoc(docId: string) {
    const next = documentIds.includes(docId)
      ? documentIds.filter((id) => id !== docId)
      : [...documentIds, docId];
    onSetIds(next);
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label className="flex items-center gap-1.5 text-xs">
          <Pin className="h-3.5 w-3.5" />
          Pin specific documents
          {documentIds.length > 0 && <Badge variant="indigo">{documentIds.length}</Badge>}
        </Label>
        {documentIds.length > 0 && (
          <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => onSetIds([])}>
            Clear
          </Button>
        )}
      </div>
      <p className="text-[11px] leading-snug text-muted-foreground">
        Restrict retrieval to specific documents from the selected knowledge bases.
      </p>
      {selectedKbIds.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
          Select at least one knowledge base first.
        </p>
      ) : docQueries.pending ? (
        <div className="space-y-2">
          <Skeleton className="h-7 w-full" />
          <Skeleton className="h-7 w-full" />
        </div>
      ) : docQueries.error ? (
        <ErrorState
          error={docQueries.error}
          title="Could not load documents"
          onRetry={() => void queryClient.refetchQueries({ queryKey: ["documents"] })}
          className="py-2"
        />
      ) : docQueries.documents.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
          No documents in the selected knowledge bases yet.
        </p>
      ) : (
        <>
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter documents"
            className="h-7 text-xs"
          />
          <div className="max-h-48 min-w-0 space-y-2 overflow-x-hidden overflow-y-auto rounded-lg border border-border p-1.5">
            {filteredGrouped.map((group) => (
              <div key={group.kbId} className="space-y-1">
                <p className="flex items-center gap-1.5 px-1 pt-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  <Database className="h-3 w-3" />
                  <span className="truncate">{resolveKbName(group.kbId)}</span>
                </p>
                {group.docs.map((doc) => {
                  const checked = documentIds.includes(doc.id);
                  return (
                    <label
                      key={doc.id}
                      className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-sm transition-colors hover:bg-accent"
                    >
                      <Checkbox checked={checked} onCheckedChange={() => toggleDoc(doc.id)} />
                      <span className="flex min-w-0 flex-1 items-center gap-1.5">
                        <FileText className="h-3 w-3 shrink-0 text-muted-foreground" />
                        <span className="truncate text-xs">{doc.filename}</span>
                      </span>
                      {doc.status !== "indexed" && (
                        <span className="shrink-0 text-[10px] capitalize text-amber-600 dark:text-amber-400">
                          {doc.status}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            ))}
            {filteredGrouped.length === 0 && (
              <p className="px-2 py-2 text-center text-xs text-muted-foreground">No matching documents.</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function ConfigPanel({ conversationId, className }: { conversationId: string; className?: string }) {
  const queryClient = useQueryClient();
  const configQuery = useConfiguration(conversationId);
  const conversationQuery = useConversation(conversationId);
  const kbQuery = useKnowledgeBases();
  const saveMutation = useSaveConfiguration(conversationId);
  const updateConversationMutation = useUpdateConversation();


  const [state, setState] = useState<ConfigState | null>(null);
  const [kbSearch, setKbSearch] = useState("");
  const [maxClarificationsInput, setMaxClarificationsInput] = useState<string>("");

  useEffect(() => {
    const data = configQuery.data;
    if (!data) return;
    setState((prev) => {
      const dirty = prev && JSON.stringify(prev.draft) !== JSON.stringify(prev.baseline);
      if (dirty) return prev;
      const normalized = withV2Defaults(data.configuration);
      return { draft: normalized, baseline: normalized, version: data.version };
    });
  }, [configQuery.data]);

  const draft = state?.draft ?? null;

  // ---- chat documents upload (per-chat docs into the first selected KB) ----
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const uploadMutation = useUploadDocument();
  const [chatUploadPending, setChatUploadPending] = useState(false);
  const [chatUploadDone, setChatUploadDone] = useState(0);
  const [chatUploadTotal, setChatUploadTotal] = useState(0);

  const handleChatUpload = useCallback(
    async (files: FileList | null) => {
      if (!files || files.length === 0 || !draft) return;
      const targetKbId = draft.retrieval.knowledge_base_ids[0];
      if (!targetKbId) {
        toast.error("Select a knowledge base first");
        return;
      }
      const MAX_BYTES = 25 * 1024 * 1024;
      const list = Array.from(files);
      const oversized = list.filter((f) => f.size > MAX_BYTES);
      if (oversized.length > 0) {
        toast.error(
          `${oversized.length} file(s) exceed 25 MB`,
          { description: oversized.map((f) => f.name).join(", ").slice(0, 140) },
        );
      }
      const toUpload = list.filter((f) => f.size <= MAX_BYTES);
      if (toUpload.length === 0) return;

      setChatUploadPending(true);
      setChatUploadTotal(toUpload.length);
      setChatUploadDone(0);
      let ok = 0;
      for (const file of toUpload) {
        try {
          await uploadMutation.mutateAsync({
            file,
            kbId: targetKbId,
            docMetadata: JSON.stringify({ origin: "chat" }),
          } as Parameters<typeof uploadMutation.mutateAsync>[0]);
          ok += 1;
        } catch {
          // toast already surfaced by the hook
        }
        setChatUploadDone((n) => n + 1);
      }
      setChatUploadPending(false);
      if (ok > 0) {
        toast.success(
          `${ok} document${ok > 1 ? "s" : ""} uploaded — indexing now`,
          { description: "They become selectable in this list once indexed." },
        );
        void queryClient.invalidateQueries({ queryKey: ["documents"] });
        void queryClient.invalidateQueries({ queryKey: ["knowledge-bases"] });
      }
    },
    [draft, uploadMutation, queryClient],
  );

  // Sync the max-clarifications text input with the draft (null = empty = unlimited).
  useEffect(() => {
    if (!draft) return;
    setMaxClarificationsInput(
      draft.human_in_the_loop.max_clarifications === null
        ? ""
        : String(draft.human_in_the_loop.max_clarifications),
    );
  }, [draft?.human_in_the_loop.max_clarifications]); // eslint-disable-line react-hooks/exhaustive-deps

  // KB id → name lookup for the pinned-documents picker.
  const kbNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const kb of kbQuery.data ?? []) map.set(kb.id, kb.name);
    return map;
  }, [kbQuery.data]);
  const resolveKbName = useCallback(
    (kbId: string) => kbNames.get(kbId) ?? `${kbId.slice(0, 8)}…`,
    [kbNames],
  );

  const dirty = useMemo(
    () =>
      Boolean(
        state &&
          configQuery.data &&
          JSON.stringify(state.draft) !== JSON.stringify(state.baseline),
      ),
    [state, configQuery.data],
  );

  function updateDraft(updater: (draft: ConversationConfig) => ConversationConfig) {
    setState((prev) => (prev ? { ...prev, draft: updater(prev.draft) } : prev));
  }

  function setQueryExpansion(v: boolean) {
    updateDraft((d) => ({ ...d, retrieval: { ...d.retrieval, query_expansion: v } }));
  }

  /**
   * RAG fusion is the single user-facing "query intelligence" toggle: enabling
   * it forces retrieval.query_expansion AND agents.query_decomposition on;
   * disabling clears all three (mirrors the backend validator, Addendum 4).
   */
  function setRagFusion(v: boolean) {
    updateDraft((d) => ({
      ...d,
      retrieval: { ...d.retrieval, rag_fusion: v, query_expansion: v },
      agents: { ...d.agents, query_decomposition: v },
    }));
  }

  function setMaxClarifications(rawValue: string) {
    setMaxClarificationsInput(rawValue);
    const trimmed = rawValue.trim();
    // Empty input = unlimited (null). Anything invalid or < 1 clamps to 1.
    const value =
      trimmed === ""
        ? null
        : (() => {
            const parsed = Math.floor(Number(trimmed));
            return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
          })();
    updateDraft((d) => ({
      ...d,
      human_in_the_loop: { ...d.human_in_the_loop, max_clarifications: value },
    }));
  }

  /** Reset the draft to the platform defaults; Save still has to be pressed. */
  function handleResetDefaults() {
    setState((prev) => (prev ? { ...prev, draft: withV2Defaults(DEFAULT_CONFIGURATION) } : prev));
    toast.info("Configuration reset — press Save to apply");
  }

  /**
   * Incognito is a per-conversation mode, not part of the versioned config
   * payload — PATCH /conversations/{id} immediately on toggle (Addendum 4).
   */
  function setIncognito(v: boolean) {
    void updateConversationMutation
      .mutateAsync({ conversationId, data: { incognito: v } })
      .then(() => {
        toast.success(v ? "Incognito mode on" : "Incognito mode off", {
          description: v
            ? "Nothing will be learned from this chat."
            : "NEXUS will learn from this chat again.",
        });
      })
      .catch(() => undefined); // error already toasted by the mutation
  }

  const filteredKbs = useMemo(() => {
    const items = kbQuery.data ?? [];
    const q = kbSearch.trim().toLowerCase();
    return q ? items.filter((kb) => kb.name.toLowerCase().includes(q)) : items;
  }, [kbQuery.data, kbSearch]);

  if (configQuery.isPending) {
    return (
      <div className={cn("space-y-4 p-4", className)}>
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-40 w-full rounded-lg" />
      </div>
    );
  }

  if (configQuery.isError || !draft) {
    return (
      <div className={cn("p-4", className)}>
        <ErrorState
          error={configQuery.error}
          title="Failed to load configuration"
          onRetry={() => void configQuery.refetch()}
        />
      </div>
    );
  }

  const selectedKbCount = draft.retrieval.knowledge_base_ids.length;

  const fusionOn = draft.retrieval.rag_fusion;
  const cacheOn = draft.cache.semantic_enabled;
  const hitlOn = draft.human_in_the_loop.enabled;
  const incognito = conversationQuery.data?.incognito ?? false;

  return (
    <div className={cn("flex h-full min-h-0 flex-col", className)}>
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-indigo-500" />
          <h3 className="text-sm font-semibold">Configuration</h3>
          <Badge variant="muted">v{state?.version ?? "—"}</Badge>
        </div>
        {/* Reset to defaults — visible on both tabs (header sits above them). */}
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1.5 px-2 text-[11px] text-muted-foreground"
          onClick={handleResetDefaults}
          title="Reset to defaults"
        >
          <Undo2 className="h-3.5 w-3.5" />
          Reset to defaults
        </Button>
      </div>

      <Tabs defaultValue="basic" className="flex min-h-0 flex-1 flex-col gap-0">
        <div className="px-4 pt-3">
          <TabsList className="w-full">
            <TabsTrigger value="basic" className="flex-1">Basic</TabsTrigger>
            <TabsTrigger value="advanced" className="flex-1">Advanced</TabsTrigger>
          </TabsList>
        </div>

        {/* Plain bounded scroll region — Radix ScrollArea can grow past the panel horizontally. */}
        <div className="min-h-0 w-full flex-1 overflow-x-hidden overflow-y-auto">
          {/* ── Basic ── */}
          <TabsContent value="basic" className="mx-4 mb-4 mt-3 min-w-0 space-y-5">
            <SwitchRow
              label="Incognito mode"
              description="Nothing is learned from this chat — no summaries, no memories, no title learning."
              checked={incognito}
              disabled={updateConversationMutation.isPending}
              onCheckedChange={setIncognito}
            />

            <Separator />

            <div className="min-w-0 space-y-2">
              <div className="flex items-center justify-between">
                <Label className="flex items-center gap-1.5 text-xs">
                  <Database className="h-3.5 w-3.5" />
                  Knowledge bases
                  <Badge variant="indigo">{selectedKbCount}</Badge>
                </Label>
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-[11px]"
                    onClick={() =>
                      updateDraft((d) => ({
                        ...d,
                        retrieval: {
                          ...d.retrieval,
                          knowledge_base_ids: (kbQuery.data ?? []).map((kb) => kb.id),
                        },
                      }))
                    }
                  >
                    All
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-[11px]"
                    onClick={() =>
                      updateDraft((d) => ({
                        ...d,
                        retrieval: { ...d.retrieval, knowledge_base_ids: [] },
                      }))
                    }
                  >
                    None
                  </Button>
                </div>
              </div>
              <Input
                value={kbSearch}
                onChange={(e) => setKbSearch(e.target.value)}
                placeholder="Filter knowledge bases"
                className="h-8 text-xs"
              />
              {kbQuery.isPending ? (
                <div className="space-y-2">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : kbQuery.isError ? (
                <ErrorState error={kbQuery.error} onRetry={() => void kbQuery.refetch()} className="py-3" />
              ) : filteredKbs.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                  No knowledge bases available. Create one under Knowledge Bases.
                </p>
              ) : (
                <div className="max-h-56 min-w-0 space-y-1 overflow-x-hidden overflow-y-auto rounded-lg border border-border p-1.5">
                  {filteredKbs.map((kb) => {
                    const checked = draft.retrieval.knowledge_base_ids.includes(kb.id);
                    return (
                      <label
                        key={kb.id}
                        className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent"
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(v) =>
                            updateDraft((d) => ({
                              ...d,
                              retrieval: {
                                ...d.retrieval,
                                knowledge_base_ids: v
                                  ? [...d.retrieval.knowledge_base_ids, kb.id]
                                  : d.retrieval.knowledge_base_ids.filter((id) => id !== kb.id),
                              },
                            }))
                          }
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm">{kb.name}</span>
                          <span className="block text-[11px] text-muted-foreground">
                            {kb.document_count} docs
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <Separator />

            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <input
                  ref={uploadInputRef}
                  type="file"
                  multiple
                  accept=".pdf,.docx,.txt,.md,.csv,.xlsx,.html,.htm,.zip"
                  className="hidden"
                  onChange={(event) => {
                    void handleChatUpload(event.target.files);
                    event.target.value = "";
                  }}
                />
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 w-full gap-1.5 text-[11px]"
                  disabled={chatUploadPending || selectedKbCount === 0}
                  onClick={() => uploadInputRef.current?.click()}
                >
                  {chatUploadPending ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Upload className="h-3 w-3" />
                  )}
                  {chatUploadPending
                    ? `Uploading ${chatUploadDone}/${chatUploadTotal}…`
                    : "Upload documents to this chat"}
                </Button>
              </div>
              {selectedKbCount === 0 && (
                <p className="text-[10px] leading-snug text-muted-foreground">
                  Select a knowledge base first — uploads (max 25 MB per file) are added to it and become selectable here.
                </p>
              )}
            </div>

            <Separator />

            <PinnedDocumentsPicker
              selectedKbIds={draft.retrieval.knowledge_base_ids}
              documentIds={draft.retrieval.document_ids}
              onSetIds={(ids) => updateDraft((d) => ({ ...d, retrieval: { ...d.retrieval, document_ids: ids } }))}
              resolveKbName={resolveKbName}
            />

            <Separator />

            <div className="space-y-2">
              <Label className="text-xs">Retrieval mode</Label>
              <Select
                value={draft.retrieval.mode}
                onValueChange={(v) =>
                  updateDraft((d) => ({ ...d, retrieval: { ...d.retrieval, mode: v as typeof d.retrieval.mode } }))
                }
              >
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RETRIEVAL_MODES.map((mode) => (
                    <SelectItem key={mode.value} value={mode.value}>
                      <span>
                        {mode.label}
                        <span className="ml-1.5 text-xs text-muted-foreground">{mode.hint}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Separator />

            <div className="space-y-2">
              <Label className="text-xs">Response style</Label>
              <Select
                value={draft.generation.response_style}
                onValueChange={(v) =>
                  updateDraft((d) => ({
                    ...d,
                    generation: { ...d.generation, response_style: v as typeof d.generation.response_style },
                  }))
                }
              >
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RESPONSE_STYLES.map((style) => (
                    <SelectItem key={style.value} value={style.value}>
                      {style.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Separator />

            <div className="space-y-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Tools
              </p>
              <SwitchRow
                label="Web search"
                description="Search and fetch public web pages for up-to-date answers"
                checked={draft.tools.web_search_enabled}
                onCheckedChange={(v) =>
                  updateDraft((d) => ({
                    ...d,
                    tools: { ...d.tools, web_search_enabled: v, web_fetch_enabled: v },
                  }))
                }
              />
              <p className="text-[11px] leading-snug text-muted-foreground">
                Utility tools (calculator, date &amp; time) are always available.
              </p>
            </div>

            <Separator />

            <div className="space-y-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Query intelligence
              </p>
              <SwitchRow
                label="Query expansion"
                description="LLM rewrites the question into focused sub-queries"
                checked={draft.retrieval.query_expansion}
                onCheckedChange={setQueryExpansion}
                disabled={fusionOn}
              />
              <SwitchRow
                label="RAG fusion"
                description="Retrieve per sub-query and fuse results — implies expansion and decomposition"
                checked={fusionOn}
                onCheckedChange={setRagFusion}
              />
            </div>
          </TabsContent>

          {/* ── Advanced ── */}
          <TabsContent value="advanced" className="mx-4 mb-4 mt-3 space-y-5">
            <div className="space-y-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Retrieval</p>
              <SliderRow
                label="Top K"
                value={draft.retrieval.top_k}
                min={1}
                max={50}
                step={1}
                onChange={(v) => updateDraft((d) => ({ ...d, retrieval: { ...d.retrieval, top_k: v } }))}
              />
              <SliderRow
                label="Final top K"
                value={draft.retrieval.final_top_k}
                min={1}
                max={20}
                step={1}
                onChange={(v) =>
                  updateDraft((d) => ({ ...d, retrieval: { ...d.retrieval, final_top_k: v } }))
                }
              />
              <SliderRow
                label="Similarity threshold"
                value={draft.retrieval.similarity_threshold}
                min={0}
                max={1}
                step={0.05}
                format={(v) => v.toFixed(2)}
                onChange={(v) =>
                  updateDraft((d) => ({ ...d, retrieval: { ...d.retrieval, similarity_threshold: v } }))
                }
              />
              {draft.retrieval.mode === "hybrid" && (
                <SliderRow
                  label="Hybrid alpha (dense weight)"
                  value={draft.retrieval.hybrid_alpha}
                  min={0}
                  max={1}
                  step={0.05}
                  format={(v) => v.toFixed(2)}
                  onChange={(v) => updateDraft((d) => ({ ...d, retrieval: { ...d.retrieval, hybrid_alpha: v } }))}
                />
              )}
              <SwitchRow
                label="Reranking"
                description="Re-scores retrieved chunks with a cross-encoder. Requires a reranker endpoint (RERANKER_BASE_URL); when absent it is skipped automatically."
                checked={draft.retrieval.reranking_enabled}
                onCheckedChange={(v) =>
                  updateDraft((d) => ({ ...d, retrieval: { ...d.retrieval, reranking_enabled: v } }))
                }
              />
            </div>

            <Separator />

            <div className="space-y-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Human-in-the-loop
              </p>
              <SwitchRow
                label="Clarifications"
                description="Pause the agent to ask you clarifying questions"
                checked={hitlOn}
                onCheckedChange={(v) =>
                  updateDraft((d) => ({
                    ...d,
                    human_in_the_loop: { ...d.human_in_the_loop, enabled: v },
                  }))
                }
              />
              <div className={cn("space-y-2", !hitlOn && "opacity-60")}>
                <div className="flex items-center justify-between">
                  <Label htmlFor="max-clarifications" className="text-xs">
                    Max clarifications
                  </Label>
                  <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs tabular-nums">
                    {draft.human_in_the_loop.max_clarifications ?? "∞"}
                  </span>
                </div>
                <Input
                  id="max-clarifications"
                  type="number"
                  min={1}
                  disabled={!hitlOn}
                  value={maxClarificationsInput}
                  onChange={(e) => setMaxClarifications(e.target.value)}
                  placeholder="Unlimited"
                  className="h-8 text-xs"
                />
                <p className="text-[11px] text-muted-foreground">Empty = unlimited.</p>
              </div>
              <SwitchRow
                label="Allow “stop asking”"
                description="User can tell the agent to continue without more clarifications"
                checked={draft.human_in_the_loop.allow_stop_asking}
                onCheckedChange={(v) =>
                  updateDraft((d) => ({
                    ...d,
                    human_in_the_loop: { ...d.human_in_the_loop, allow_stop_asking: v },
                  }))
                }
                disabled={!hitlOn}
              />
            </div>

            <Separator />

            <div className="space-y-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Semantic cache
              </p>
              <SwitchRow
                label="Semantic cache"
                description="Tenant-scoped; automatically invalidated when documents change; web/tool-assisted answers are never cached."
                checked={cacheOn}
                onCheckedChange={(v) =>
                  updateDraft((d) => ({ ...d, cache: { ...d.cache, semantic_enabled: v } }))
                }
              />
              <SliderRow
                label="Cache similarity threshold"
                value={draft.cache.similarity_threshold}
                min={0.5}
                max={1}
                step={0.01}
                format={(v) => v.toFixed(2)}
                disabled={!cacheOn}
                onChange={(v) => updateDraft((d) => ({ ...d, cache: { ...d.cache, similarity_threshold: v } }))}
              />
            </div>

            <Separator />

            <div className="space-y-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Agents</p>
              <SwitchRow
                label="Dynamic routing"
                description="Classify each query and pick the best pipeline"
                checked={draft.agents.dynamic_routing}
                onCheckedChange={(v) => updateDraft((d) => ({ ...d, agents: { ...d.agents, dynamic_routing: v } }))}
              />
              {/* agents.query_decomposition intentionally has no toggle: the RAG fusion
                  switch on the Basic tab owns it (Addendum 4 — single user-facing option). */}
              <SwitchRow
                label="Deep research crew"
                description="Allow CrewAI multi-agent research for complex tasks"
                checked={draft.agents.allow_crew_research}
                onCheckedChange={(v) => updateDraft((d) => ({ ...d, agents: { ...d.agents, allow_crew_research: v } }))}
              />
              <SliderRow
                label="Max iterations"
                value={draft.agents.max_iterations}
                min={1}
                max={10}
                step={1}
                onChange={(v) => updateDraft((d) => ({ ...d, agents: { ...d.agents, max_iterations: v } }))}
              />
              <SliderRow
                label="Max parallel tasks"
                value={draft.agents.max_parallel_tasks}
                min={1}
                max={5}
                step={1}
                onChange={(v) => updateDraft((d) => ({ ...d, agents: { ...d.agents, max_parallel_tasks: v } }))}
              />
            </div>

            <Separator />

            <div className="space-y-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Generation</p>
              <SliderRow
                label="Temperature"
                value={draft.generation.temperature}
                min={0}
                max={2}
                step={0.1}
                format={(v) => v.toFixed(1)}
                onChange={(v) => updateDraft((d) => ({ ...d, generation: { ...d.generation, temperature: v } }))}
              />
              <SliderRow
                label="Max output tokens"
                value={draft.generation.max_output_tokens}
                min={128}
                max={8192}
                step={128}
                onChange={(v) =>
                  updateDraft((d) => ({ ...d, generation: { ...d.generation, max_output_tokens: v } }))
                }
              />
            </div>
          </TabsContent>
        </div>
      </Tabs>

      {/* Save / discard */}
      <div className="border-t border-border p-3">
        {dirty && (
          <p className="mb-2 text-center text-[11px] text-amber-600 dark:text-amber-400">
            Unsaved changes — a new version will be created.
          </p>
        )}
        <div className="flex gap-2">
          <Button
            variant="outline"
            className="flex-1"
            disabled={!dirty || saveMutation.isPending}
            onClick={() =>
              setState((prev) => (prev ? { ...prev, draft: prev.baseline } : prev))
            }
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Discard
          </Button>
          <Button
            variant="gradient"
            className="flex-1"
            disabled={!dirty || saveMutation.isPending}
            onClick={() => {
              if (!state) return;
              void saveMutation.mutateAsync(state.draft).then((data) => {
                const saved = withV2Defaults(data.configuration);
                setState({ draft: saved, baseline: saved, version: data.version });
                toast.success("Configuration saved", { description: `Version ${data.version}` });
              });
            }}
          >
            <Save className="h-3.5 w-3.5" />
            {saveMutation.isPending ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );
}
