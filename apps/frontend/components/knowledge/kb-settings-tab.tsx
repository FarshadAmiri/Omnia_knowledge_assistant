"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Save, Settings, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useDeleteKnowledgeBase, useUpdateKnowledgeBase } from "@/hooks/use-knowledge-bases";
import type { KnowledgeBase } from "@/types/api";
import { formatDate } from "@/lib/utils";
import { getErrorMessage } from "@/lib/api";

type KbSettingsTabProps = {
  kb: KnowledgeBase;
};

export function KbSettingsTab({ kb }: KbSettingsTabProps) {
  const router = useRouter();
  const updateMutation = useUpdateKnowledgeBase(kb.id);
  const deleteMutation = useDeleteKnowledgeBase();

  const [name, setName] = useState(kb.name);
  const [description, setDescription] = useState(kb.description ?? "");
  const [deleteOpen, setDeleteOpen] = useState(false);

  useEffect(() => {
    setName(kb.name);
    setDescription(kb.description ?? "");
  }, [kb]);

  const dirty = name !== kb.name || description !== (kb.description ?? "");

  async function handleSave() {
    try {
      await updateMutation.mutateAsync({
        name: name.trim(),
        description: description.trim() || null,
      });
      toast.success("Knowledge base updated");
    } catch (error) {
      toast.error("Update failed", { description: getErrorMessage(error) });
    }
  }

  return (
    <div className="max-w-2xl space-y-6">
      <div className="rounded-xl border border-border bg-card p-5">
        <div className="mb-4 flex items-center gap-2">
          <Settings className="h-4 w-4 text-indigo-500" />
          <h3 className="text-sm font-semibold">General</h3>
        </div>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="kb-edit-name">Name</Label>
            <Input id="kb-edit-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="kb-edit-description">Description</Label>
            <Textarea
              id="kb-edit-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
            />
          </div>
          <Button
            variant="gradient"
            onClick={() => void handleSave()}
            disabled={!dirty || !name.trim() || updateMutation.isPending}
          >
            <Save className="h-4 w-4" />
            {updateMutation.isPending ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </div>

      <div className="rounded-xl border border-border bg-card p-5">
        <h3 className="mb-4 text-sm font-semibold">Details</h3>
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <div className="flex items-center justify-between gap-4 sm:block">
            <dt className="text-muted-foreground">Visibility</dt>
            <dd className="mt-0 sm:mt-1">
              <Badge variant={kb.visibility === "organization" ? "indigo" : "muted"} className="capitalize">
                {kb.visibility}
              </Badge>
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 sm:block">
            <dt className="text-muted-foreground">Status</dt>
            <dd className="mt-0 capitalize sm:mt-1">{kb.status}</dd>
          </div>
          <div className="flex items-center justify-between gap-4 sm:block">
            <dt className="text-muted-foreground">Chunking</dt>
            <dd className="mt-0 sm:mt-1">
              <Badge variant="outline">
                {kb.chunking.strategy} · {kb.chunking.chunk_size}/{kb.chunking.chunk_overlap}
              </Badge>
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 sm:block">
            <dt className="text-muted-foreground">Embedding profile</dt>
            <dd className="mt-0 sm:mt-1">
              {kb.embedding_profile ? (
                <Badge variant="outline">
                  {kb.embedding_profile.model} · {kb.embedding_profile.dimensions}d
                </Badge>
              ) : (
                "—"
              )}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 sm:block">
            <dt className="text-muted-foreground">Created</dt>
            <dd className="mt-0 sm:mt-1">{formatDate(kb.created_at)}</dd>
          </div>
          <div className="flex items-center justify-between gap-4 sm:block">
            <dt className="text-muted-foreground">My permissions</dt>
            <dd className="mt-0 flex flex-wrap gap-1 sm:mt-1">
              {kb.my_permissions.map((p) => (
                <Badge key={p} variant="muted" className="capitalize">
                  {p}
                </Badge>
              ))}
            </dd>
          </div>
        </dl>
      </div>

      <Separator />

      <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-5">
        <div className="mb-1 flex items-center gap-2">
          <Trash2 className="h-4 w-4 text-destructive" />
          <h3 className="text-sm font-semibold text-destructive">Danger zone</h3>
        </div>
        <p className="mb-4 text-sm text-muted-foreground">
          Deleting this knowledge base permanently removes every document, its vectors, and
          grants. Assistants using it will lose access immediately.
        </p>
        <Button variant="destructive" onClick={() => setDeleteOpen(true)}>
          <Trash2 className="h-4 w-4" />
          Delete knowledge base
        </Button>
      </div>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete knowledge base?"
        description="This action cannot be undone. All documents and embeddings will be destroyed."
        confirmLabel="Delete permanently"
        confirmKeyword={kb.name}
        destructive
        loading={deleteMutation.isPending}
        onConfirm={() => {
          void deleteMutation
            .mutateAsync(kb.id)
            .then(() => {
              toast.success("Knowledge base deleted", { description: kb.name });
              router.push("/knowledge");
            })
            .catch((error) => {
              toast.error("Delete failed", { description: getErrorMessage(error) });
            });
        }}
      />
    </div>
  );
}
