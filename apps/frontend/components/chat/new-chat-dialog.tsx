"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Bot, Sparkles } from "lucide-react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useAssistants } from "@/hooks/use-assistants";
import { useCreateConversation } from "@/hooks/use-conversations";
import { useActiveOrg } from "@/stores/auth";
import { getErrorMessage } from "@/lib/api";

type NewChatDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function NewChatDialog({ open, onOpenChange }: NewChatDialogProps) {
  const router = useRouter();
  const activeOrg = useActiveOrg();
  const assistantsQuery = useAssistants(activeOrg?.id);
  const createMutation = useCreateConversation();
  const [assistantId, setAssistantId] = useState<string>("none");

  useEffect(() => {
    if (open) setAssistantId("none");
  }, [open]);

  async function handleCreate() {
    try {
      const conversation = await createMutation.mutateAsync({
        assistant_id: assistantId !== "none" ? assistantId : undefined,
        organization_id: activeOrg?.id,
        incognito: false,
      });
      onOpenChange(false);
      router.push(`/chat/${conversation.id}`);
    } catch (error) {
      toast.error("Could not start chat", { description: getErrorMessage(error) });
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-indigo-500" />
            Start a new chat
          </DialogTitle>
          <DialogDescription>
            Pick an assistant to give the conversation a persona and default configuration, or
            continue without one.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="assistant-select">Assistant (optional)</Label>
          {assistantsQuery.isPending ? (
            <Skeleton className="h-9 w-full" />
          ) : (
            <Select value={assistantId} onValueChange={setAssistantId}>
              <SelectTrigger id="assistant-select">
                <SelectValue placeholder="No assistant" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">
                  <span className="flex items-center gap-2">
                    <Bot className="h-3.5 w-3.5 text-muted-foreground" />
                    No assistant (default behavior)
                  </span>
                </SelectItem>
                {(assistantsQuery.data ?? []).map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    <span className="flex items-center gap-2">
                      <Bot className="h-3.5 w-3.5 text-indigo-500" />
                      {a.name}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {assistantsQuery.data && assistantsQuery.data.length === 0 && (
            <p className="text-xs text-muted-foreground">
              You have no assistants yet — conversations still work with default settings.
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="gradient"
            onClick={() => void handleCreate()}
            disabled={createMutation.isPending}
          >
            {createMutation.isPending ? "Creating…" : "Start chat"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
