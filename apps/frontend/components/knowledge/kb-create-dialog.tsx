"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronsUpDown, LibraryBig } from "lucide-react";
import { toast } from "sonner";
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
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { useCreateKnowledgeBase } from "@/hooks/use-knowledge-bases";
import { useActiveMembership } from "@/stores/auth";
import { CHUNKING_STRATEGIES } from "@/lib/constants";
import { getErrorMessage } from "@/lib/api";

type KbCreateDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function KbCreateDialog({ open, onOpenChange }: KbCreateDialogProps) {
  const router = useRouter();
  const membership = useActiveMembership();
  const createMutation = useCreateKnowledgeBase();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"private" | "organization">("private");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [strategy, setStrategy] = useState<"recursive" | "fixed" | "structure">("recursive");
  const [chunkSize, setChunkSize] = useState(1000);
  const [chunkOverlap, setChunkOverlap] = useState(150);

  function reset() {
    setName("");
    setDescription("");
    setVisibility("private");
    setAdvancedOpen(false);
    setStrategy("recursive");
    setChunkSize(1000);
    setChunkOverlap(150);
  }

  async function handleCreate() {
    if (!membership) return;
    try {
      const kb = await createMutation.mutateAsync({
        organization_id: membership.organization.id,
        name: name.trim(),
        description: description.trim() || undefined,
        visibility,
        chunking: advancedOpen
          ? { strategy, chunk_size: chunkSize, chunk_overlap: chunkOverlap }
          : undefined,
      });
      onOpenChange(false);
      reset();
      toast.success("Knowledge base created", { description: kb.name });
      router.push(`/knowledge/${kb.id}`);
    } catch (error) {
      toast.error("Create failed", { description: getErrorMessage(error) });
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LibraryBig className="h-4 w-4 text-indigo-500" />
            New knowledge base
          </DialogTitle>
          <DialogDescription>
            Documents you upload will be chunked, embedded, and made available to assistants
            you authorize.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="kb-name">Name</Label>
            <Input
              id="kb-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Product Documentation"
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="kb-description">Description</Label>
            <Textarea
              id="kb-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What lives in this knowledge base?"
              rows={2}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Visibility</Label>
            <Select value={visibility} onValueChange={(v) => setVisibility(v as "private" | "organization")}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="private">Private — only you and people you grant access</SelectItem>
                <SelectItem value="organization">Organization — every member can read</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <Separator />

          <div className="flex items-center justify-between">
            <div>
              <Label className="text-sm">Custom chunking</Label>
              <p className="text-xs text-muted-foreground">
                Override how documents are split before embedding
              </p>
            </div>
            <Switch checked={advancedOpen} onCheckedChange={setAdvancedOpen} />
          </div>
          {advancedOpen && (
            <div className="space-y-3 rounded-lg border border-border p-3">
              <div className="space-y-1.5">
                <Label className="text-xs">Strategy</Label>
                <Select
                  value={strategy}
                  onValueChange={(v) => setStrategy(v as "recursive" | "fixed" | "structure")}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CHUNKING_STRATEGIES.map((s) => (
                      <SelectItem key={s.value} value={s.value}>
                        <span>
                          {s.label}
                          <span className="ml-1.5 text-xs text-muted-foreground">{s.hint}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="chunk-size" className="text-xs">Chunk size</Label>
                  <Input
                    id="chunk-size"
                    type="number"
                    min={100}
                    max={8000}
                    value={chunkSize}
                    onChange={(e) => setChunkSize(Number(e.target.value) || 1000)}
                    className="h-8"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="chunk-overlap" className="text-xs">Chunk overlap</Label>
                  <Input
                    id="chunk-overlap"
                    type="number"
                    min={0}
                    max={2000}
                    value={chunkOverlap}
                    onChange={(e) => setChunkOverlap(Number(e.target.value) || 0)}
                    className="h-8"
                  />
                </div>
              </div>
            </div>
          )}

          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <ChevronsUpDown className="h-3 w-3" />
            Creating in <span className="font-medium text-foreground">{membership?.organization.name ?? "—"}</span>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="gradient"
            disabled={!name.trim() || createMutation.isPending}
            onClick={() => void handleCreate()}
          >
            {createMutation.isPending ? "Creating…" : "Create knowledge base"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
