"use client";

import { useRef, useState } from "react";
import { FileUp, Loader2, Trash2, UploadCloud } from "lucide-react";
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
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { useUploadDocument, type UploadChunkingOverride } from "@/hooks/use-documents";
import { CHUNKING_STRATEGIES } from "@/lib/constants";
import { formatBytes, cn } from "@/lib/utils";
import { getErrorMessage } from "@/lib/api";

type UploadDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kbId: string;
  kbName: string;
};

export function UploadDialog({ open, onOpenChange, kbId, kbName }: UploadDialogProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadMutation = useUploadDocument();

  const [files, setFiles] = useState<File[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [strategy, setStrategy] = useState<"recursive" | "fixed" | "structure">("recursive");
  const [chunkSize, setChunkSize] = useState(1000);
  const [chunkOverlap, setChunkOverlap] = useState(150);
  const [docType, setDocType] = useState("");
  const [department, setDepartment] = useState("");
  const [tags, setTags] = useState("");

  function addFiles(list: FileList | null) {
    if (!list) return;
    setFiles((prev) => [...prev, ...Array.from(list)]);
  }

  function reset() {
    setFiles([]);
    setDragActive(false);
    setOverrideOpen(false);
    setDocType("");
    setDepartment("");
    setTags("");
    if (inputRef.current) inputRef.current.value = "";
  }

  async function handleUpload() {
    if (files.length === 0) return;
    const chunking: UploadChunkingOverride | undefined = overrideOpen
      ? { strategy, chunk_size: chunkSize, chunk_overlap: chunkOverlap }
      : undefined;
    const metaParts = [
      docType.trim() && `"doc_type": "${docType.trim()}"`,
      department.trim() && `"department": "${department.trim()}"`,
      tags.trim() &&
        `"tags": [${tags
          .split(",")
          .map((t) => `"${t.trim()}"`)
          .filter((t) => t !== '""')
          .join(", ")}]`,
    ].filter(Boolean);
    const docMetadata = metaParts.length > 0 ? `{${metaParts.join(", ")}}` : undefined;

    let failed = 0;
    for (const file of files) {
      try {
        await uploadMutation.mutateAsync({ file, kbId, chunking, docMetadata });
      } catch (error) {
        failed += 1;
        toast.error(`Upload failed: ${file.name}`, { description: getErrorMessage(error) });
      }
    }
    if (failed === 0) {
      toast.success(
        files.length === 1 ? "Upload complete" : `Uploaded ${files.length} documents`,
        { description: "Ingestion runs in the background — status updates live." },
      );
    }
    onOpenChange(false);
    reset();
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
            <FileUp className="h-4 w-4 text-indigo-500" />
            Upload documents
          </DialogTitle>
          <DialogDescription>
            Files are queued for ingestion into <span className="font-medium text-foreground">{kbName}</span>.
            PDF, DOCX, Markdown, HTML and TXT are supported.
          </DialogDescription>
        </DialogHeader>

        <div
          className={cn(
            "flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-8 text-center transition-colors",
            dragActive ? "border-indigo-500 bg-indigo-500/5" : "border-border hover:bg-muted/30",
          )}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            addFiles(e.dataTransfer.files);
          }}
        >
          <UploadCloud className="mb-2 h-8 w-8 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">
            Drag & drop files here, or{" "}
            <button
              type="button"
              className="font-medium text-indigo-500 hover:underline"
              onClick={() => inputRef.current?.click()}
            >
              browse
            </button>
          </p>
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => addFiles(e.target.files)}
          />
        </div>

        {files.length > 0 && (
          <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-lg border border-border p-2">
            {files.map((file, i) => (
              <div
                key={`${file.name}-${i}`}
                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{file.name}</p>
                  <p className="text-xs text-muted-foreground">{formatBytes(file.size)}</p>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center justify-between">
          <div>
            <Label className="text-sm">Chunking override</Label>
            <p className="text-xs text-muted-foreground">Uses the knowledge base default when off</p>
          </div>
          <Switch checked={overrideOpen} onCheckedChange={setOverrideOpen} />
        </div>
        {overrideOpen && (
          <div className="space-y-3 rounded-lg border border-border p-3">
            <div className="space-y-1.5">
              <Label className="text-xs">Strategy</Label>
              <Select value={strategy} onValueChange={(v) => setStrategy(v as typeof strategy)}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CHUNKING_STRATEGIES.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">Chunk size</Label>
                <Input
                  type="number"
                  min={100}
                  max={8000}
                  value={chunkSize}
                  onChange={(e) => setChunkSize(Number(e.target.value) || 1000)}
                  className="h-8"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Chunk overlap</Label>
                <Input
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

                  <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="doc-type">Document type (optional)</Label>
              <Input
                id="doc-type"
                value={docType}
                onChange={(e) => setDocType(e.target.value)}
                placeholder="manual, spec, report…"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="doc-department">Department (optional)</Label>
              <Input
                id="doc-department"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                placeholder="operations, field service…"
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="doc-tags">Tags (optional, comma-separated)</Label>
            <Input
              id="doc-tags"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="safety, battery, maintenance"
            />
            <p className="text-[11px] text-muted-foreground">
              Stored on every chunk and returned with search results — improves retrieval filtering.
            </p>
          </div>
          <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="gradient"
            disabled={files.length === 0 || uploadMutation.isPending}
            onClick={() => void handleUpload()}
          >
            {uploadMutation.isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Uploading…
              </>
            ) : (
              `Upload ${files.length > 0 ? `${files.length} file${files.length === 1 ? "" : "s"}` : ""}`
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
