"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Bot,
  Calculator,
  Clock,
  Database,
  FileSpreadsheet,
  Globe,
  Search,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useCreateAssistant,
  useSetAssistantKbs,
  useSetAssistantTools,
  useUpdateAssistant,
} from "@/hooks/use-assistants";
import { useKnowledgeBases } from "@/hooks/use-knowledge-bases";
import { useTools } from "@/hooks/use-tools";
import { useActiveMembership } from "@/stores/auth";
import type { Assistant, AssistantTool, Tool } from "@/types/api";
import { api, getErrorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";

/** Best-effort icon for a registered tool, keyed on its name/type. */
function toolIconFor(tool: Tool): LucideIcon {
  const haystack = `${tool.name} ${tool.tool_type}`.toLowerCase();
  if (haystack.includes("search")) return Search;
  if (haystack.includes("fetch") || haystack.includes("web") || haystack.includes("http")) return Globe;
  if (haystack.includes("calc")) return Calculator;
  if (haystack.includes("date") || haystack.includes("time")) return Clock;
  if (haystack.includes("sheet") || haystack.includes("spread")) return FileSpreadsheet;
  return Wrench;
}

type AssistantDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** When set, the dialog edits this assistant instead of creating one. */
  assistant?: Assistant | null;
};

export function AssistantDialog({ open, onOpenChange, assistant }: AssistantDialogProps) {
  const queryClient = useQueryClient();
  const membership = useActiveMembership();
  const kbQuery = useKnowledgeBases();
  const toolsQuery = useTools();

  const createMutation = useCreateAssistant();
  const updateMutation = useUpdateAssistant(assistant?.id ?? "");
  const setKbsMutation = useSetAssistantKbs(assistant?.id ?? "");
  const setToolsMutation = useSetAssistantTools(assistant?.id ?? "");

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [visibility, setVisibility] = useState<"private" | "organization">("organization");
  const [kbIds, setKbIds] = useState<string[]>([]);
  const [toolState, setToolState] = useState<Record<string, boolean>>({});

  const isEdit = Boolean(assistant);

  useEffect(() => {
    if (!open) return;
    setName(assistant?.name ?? "");
    setDescription(assistant?.description ?? "");
    setSystemPrompt(assistant?.system_prompt ?? "");
    setVisibility(assistant?.visibility ?? "organization");
    setKbIds(assistant?.knowledge_base_ids ?? []);
    const toolMap: Record<string, boolean> = {};
    for (const t of assistant?.tools ?? []) toolMap[t.tool_id] = t.enabled;
    // Default newly available tools to their server-side "enabled" flag.
    for (const t of toolsQuery.data ?? []) {
      if (!(t.id in toolMap)) toolMap[t.id] = t.enabled;
    }
    setToolState(toolMap);
  }, [open, assistant, toolsQuery.data]);

  const visibleKbs = useMemo(() => kbQuery.data ?? [], [kbQuery.data]);
  const canManage = !isEdit || (assistant?.my_permissions ?? []).includes("manage");
  const readOnly = !canManage && isEdit;
  const enabledToolCount = (toolsQuery.data ?? []).filter((t) => toolState[t.id] ?? t.enabled).length;

  async function handleSave() {
    try {
      if (isEdit && assistant) {
        await updateMutation.mutateAsync({
          name: name.trim(),
          description: description.trim() || undefined,
          system_prompt: systemPrompt.trim() || undefined,
        });
        await setKbsMutation.mutateAsync(kbIds);
        await setToolsMutation.mutateAsync(
          Object.entries(toolState).map(([tool_id, enabled]) => ({ tool_id, enabled })),
        );
        toast.success("Assistant updated", { description: assistant.name });
      } else {
        if (!membership) return;
        const created = await createMutation.mutateAsync({
          organization_id: membership.organization.id,
          name: name.trim(),
          description: description.trim() || undefined,
          system_prompt: systemPrompt.trim() || undefined,
          visibility,
        });
        if (kbIds.length > 0) {
          await setKbsMutation.mutateAsync(kbIds);
        }
        // Tools are not part of the create payload — apply them explicitly
        // so the dialog's toggles are always honored.
        const toolPayload: AssistantTool[] = Object.entries(toolState).map(([tool_id, enabled]) => ({
          tool_id,
          enabled,
        }));
        if (toolPayload.length > 0) {
          await api.put(`/assistants/${created.id}/tools`, { tools: toolPayload });
          void queryClient.invalidateQueries({ queryKey: ["assistants"] });
        }
        toast.success("Assistant created", { description: created.name });
      }
      onOpenChange(false);
    } catch (error) {
      toast.error(isEdit ? "Update failed" : "Create failed", { description: getErrorMessage(error) });
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] max-w-xl flex-col gap-0 overflow-hidden p-0 sm:rounded-xl">
        <DialogHeader className="shrink-0 border-b border-border px-6 py-4">
          <DialogTitle className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-indigo-500" />
            {isEdit ? `Edit ${assistant?.name ?? "assistant"}` : "New assistant"}
          </DialogTitle>
          <DialogDescription>
            Assistants bundle a system prompt, knowledge bases, and tools into a shareable persona.
          </DialogDescription>
        </DialogHeader>

        {/* Scrollable body region */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="assistant-name">Name</Label>
              <Input
                id="assistant-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Support Copilot"
                disabled={readOnly}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="assistant-description">Description</Label>
              <Input
                id="assistant-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What is this assistant for?"
                disabled={readOnly}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="assistant-prompt">System prompt</Label>
              <Textarea
                id="assistant-prompt"
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                placeholder="You are a meticulous assistant that answers strictly from the provided knowledge bases…"
                rows={4}
                disabled={readOnly}
              />
            </div>
            {!isEdit && (
              <div className="space-y-1.5">
                <Label>Visibility</Label>
                <Select
                  value={visibility}
                  onValueChange={(v) => setVisibility(v as "private" | "organization")}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="private">Private</SelectItem>
                    <SelectItem value="organization">Organization</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}

            <Separator />

            <div className="space-y-2">
              <Label className="flex items-center gap-1.5 text-xs">
                <Database className="h-3.5 w-3.5" />
                Knowledge bases
                <Badge variant="indigo">{kbIds.length}</Badge>
              </Label>
              {kbQuery.isPending ? (
                <div className="space-y-2">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : visibleKbs.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
                  No knowledge bases available yet.
                </p>
              ) : (
                <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border p-1.5">
                  {visibleKbs.map((kb) => (
                    <label
                      key={kb.id}
                      className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent"
                    >
                      <Checkbox
                        checked={kbIds.includes(kb.id)}
                        onCheckedChange={(v) =>
                          setKbIds((prev) =>
                            v ? [...prev, kb.id] : prev.filter((id) => id !== kb.id),
                          )
                        }
                      />
                      <span className="min-w-0 flex-1 truncate">{kb.name}</span>
                      <span className="text-[11px] text-muted-foreground">{kb.document_count} docs</span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <Separator />

            {/* Tools this assistant may use */}
            <div className="space-y-2">
              <Label className="flex items-center gap-1.5 text-xs">
                <Wrench className="h-3.5 w-3.5" />
                Tools this assistant may use
                <Badge variant="indigo">{enabledToolCount}</Badge>
              </Label>
              <p className="text-[11px] leading-snug text-muted-foreground">
                Utility tools (calculator, date &amp; time) are always available — enable extra
                capabilities below.
              </p>
              {toolsQuery.isPending ? (
                <div className="space-y-2">
                  <Skeleton className="h-14 w-full rounded-lg" />
                  <Skeleton className="h-14 w-full rounded-lg" />
                </div>
              ) : (toolsQuery.data ?? []).length === 0 ? (
                <p className="rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
                  No tools registered on the platform.
                </p>
              ) : (
                <div className="divide-y divide-border rounded-lg border border-border">
                  {(toolsQuery.data ?? []).map((tool) => {
                    const ToolIcon = toolIconFor(tool);
                    const disabled = !tool.allowed_for_me || readOnly;
                    return (
                      <div
                        key={tool.id}
                        className={cn("flex items-center gap-3 px-3 py-2.5", disabled && "opacity-60")}
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-500 ring-1 ring-inset ring-indigo-500/20">
                          <ToolIcon className="h-4 w-4" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="flex items-center gap-1.5 text-sm font-medium">
                            <span className="truncate">{tool.name}</span>
                            {!tool.allowed_for_me && <Badge variant="muted">restricted</Badge>}
                          </p>
                          <p className="truncate text-[11px] text-muted-foreground">{tool.description}</p>
                        </div>
                        <Switch
                          checked={toolState[tool.id] ?? tool.enabled}
                          disabled={disabled}
                          onCheckedChange={(v) => setToolState((prev) => ({ ...prev, [tool.id]: v }))}
                          aria-label={`Toggle ${tool.name}`}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        <DialogFooter className="shrink-0 border-t border-border px-6 py-4">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="gradient"
            disabled={!name.trim() || createMutation.isPending || updateMutation.isPending}
            onClick={() => void handleSave()}
          >
            {createMutation.isPending || updateMutation.isPending
              ? "Saving…"
              : isEdit
                ? "Save changes"
                : "Create assistant"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
