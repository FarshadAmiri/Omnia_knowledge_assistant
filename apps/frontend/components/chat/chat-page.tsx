"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Brain,
  EyeOff,
  MessageSquarePlus,
  PanelRightOpen,
  Settings2,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { ConversationList } from "@/components/chat/conversation-list";
import { MemoriesModal } from "@/components/chat/memories-modal";
import { NewChatDialog } from "@/components/chat/new-chat-dialog";
import { Composer } from "@/components/chat/composer";
import { ClarificationCard } from "@/components/chat/clarification-card";
import {
  AssistantMessage,
  PendingAssistantMessage,
  UserMessage,
} from "@/components/chat/message-bubble";
import { ConfigPanel } from "@/components/chat/config-panel";
import { SourceDrawer } from "@/components/chat/source-drawer";
import {
  useConversation,
  useExecutionsForConversation,
  useMessages,
} from "@/hooks/use-conversations";
import { useCancelExecution, useStartExecution } from "@/hooks/use-executions";
import { ExecutionSocket } from "@/lib/ws";
import { TERMINAL_EVENT_TYPES } from "@/lib/constants";
import { api, getErrorMessage } from "@/lib/api";
import { useExecutionStore, isTerminalStatus } from "@/stores/execution";
import { useActiveOrg } from "@/stores/auth";
import { qk } from "@/lib/keys";
import type { Citation, Message } from "@/types/api";
import { truncate } from "@/lib/utils";

/**
 * Resolve the execution id that produced an assistant message:
 * the execution whose user_message_id is the nearest preceding user message.
 */
function resolveExecutionId(
  messages: Message[],
  message: Message,
  executions: { id: string; user_message_id: string }[] | undefined,
  runtimeMessageId: string | null,
  activeExecutionId: string | null,
): string | null {
  if (runtimeMessageId && message.id === runtimeMessageId && activeExecutionId) {
    return activeExecutionId;
  }
  const index = messages.findIndex((m) => m.id === message.id);
  if (index <= 0) return null;
  const trigger = messages[index - 1];
  if (!executions || trigger.role !== "user") return null;
  const match = executions.find((e) => e.user_message_id === trigger.id);
  return match?.id ?? null;
}

function ThreadSkeleton() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-8 px-4 py-8">
      <div className="flex justify-end">
        <Skeleton className="h-10 w-2/3 rounded-2xl" />
      </div>
      <div className="flex gap-3">
        <Skeleton className="h-7 w-7 rounded-lg" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      </div>
    </div>
  );
}

function mergeCitations(...groups: Citation[][]): Citation[] {
  const map = new Map<number, Citation>();
  for (const group of groups) {
    for (const c of group) map.set(c.index, c);
  }
  return Array.from(map.values()).sort((a, b) => a.index - b.index);
}

export function ChatPage({ conversationId }: { conversationId?: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const activeOrg = useActiveOrg();

  const [newChatOpen, setNewChatOpen] = useState(false);
  const [mobileListOpen, setMobileListOpen] = useState(false);
  const [configSheetOpen, setConfigSheetOpen] = useState(false);
  const [memoriesOpen, setMemoriesOpen] = useState(false);
  const [sourceCitation, setSourceCitation] = useState<Citation | null>(null);
  const [drawerCitations, setDrawerCitations] = useState<Citation[]>([]);
  const [activeExecutionId, setActiveExecutionId] = useState<string | null>(null);

  const socketRef = useRef<ExecutionSocket | null>(null);
  const connectedExecutionRef = useRef<string | null>(null);

  const conversationQuery = useConversation(conversationId ?? null);
  const messagesQuery = useMessages(conversationId ?? null);
  const conversationExecutionsQuery = useExecutionsForConversation(conversationId ?? "");
  const startExecutionMutation = useStartExecution();
  const cancelMutation = useCancelExecution();

  const runtime = useExecutionStore((s) =>
    activeExecutionId ? s.runtimes[activeExecutionId] ?? null : null,
  );

  // ── Terminal handling ──────────────────────────────────────────────────────

  const handleTerminal = useCallback(
    (errorMessage: string | null) => {
      if (conversationId) {
        window.setTimeout(() => {
          void queryClient.invalidateQueries({ queryKey: qk.messages(conversationId) });
          void queryClient.invalidateQueries({ queryKey: ["conversations"] });
          void queryClient.invalidateQueries({
            queryKey: qk.executions({ conversation_id: conversationId, page_size: 50 }),
          });
          void queryClient.invalidateQueries({ queryKey: ["analytics"] });
        }, 400);
      }
      if (errorMessage) {
        toast.error("Execution failed", { description: errorMessage });
      }
    },
    [conversationId, queryClient],
  );

  const connectSocket = useCallback(
    (executionId: string, lastSeq: number) => {
      socketRef.current?.close();
      const socket = new ExecutionSocket({
        executionId,
        lastSeq,
        onEnvelope: (env) => {
          useExecutionStore.getState().applyEnvelope(env);
          if (TERMINAL_EVENT_TYPES.has(env.type)) {
            const failed = env.type === "execution.failed";
            handleTerminal(failed ? ((env.data?.error as string) ?? null) : null);
          }
        },
        onStatus: (status, detail) => {
          useExecutionStore.getState().setSocketStatus(executionId, status);
          if (status === "closed" && detail?.code === 4403) {
            toast.error("Access denied to this execution");
          } else if (status === "closed" && detail?.code === 4404) {
            toast.error("Execution not found");
          }
        },
      });
      socketRef.current = socket;
      connectedExecutionRef.current = executionId;
      socket.connect();
    },
    [handleTerminal],
  );

  // Close socket when leaving the conversation or unmounting.
  useEffect(() => {
    return () => {
      socketRef.current?.close();
      socketRef.current = null;
      connectedExecutionRef.current = null;
    };
  }, [conversationId]);

  // Attach to any in-flight execution for this conversation: covers reloads
  // while an execution is running and the /chat → /chat/{id} transition.
  const executionsItems = conversationExecutionsQuery.data?.items;
  useEffect(() => {
    if (!conversationId) return;
    const store = useExecutionStore.getState();
    const activeRuntime = Object.values(store.runtimes).find(
      (r) => r.conversationId === conversationId && !isTerminalStatus(r.status),
    );
    let targetId = activeRuntime?.id ?? null;
    let lastSeq = activeRuntime?.lastSeq ?? 0;
    if (!targetId && executionsItems) {
      // Reload mid-execution: the store is empty but the server still has a
      // queued/running/waiting execution — reconnect and replay from 0.
      const inFlight = executionsItems.find(
        (e) =>
          e.conversation_id === conversationId &&
          (e.status === "queued" || e.status === "running" || e.status === "waiting_input"),
      );
      if (inFlight) {
        targetId = inFlight.id;
        lastSeq = 0;
        useExecutionStore.getState().begin(targetId, conversationId);
      }
    }
    if (!targetId) return;
    if (connectedExecutionRef.current === targetId && socketRef.current) return;
    setActiveExecutionId(targetId);
    connectSocket(targetId, lastSeq);
  }, [conversationId, executionsItems, connectSocket]);

  // Auto-open the new chat dialog when arriving via /chat?new=1.
  useEffect(() => {
    if (!conversationId && new URLSearchParams(window.location.search).get("new") === "1") {
      setNewChatOpen(true);
    }
  }, [conversationId]);

  // ── Actions ────────────────────────────────────────────────────────────────

  const attachExecution = useCallback(
    (executionId: string, conversationForExecution: string) => {
      useExecutionStore.getState().begin(executionId, conversationForExecution);
      setActiveExecutionId(executionId);
      connectSocket(executionId, 0);
    },
    [connectSocket],
  );

  const handleSend = useCallback(
    (content: string) => {
      if (conversationId) {
        void startExecutionMutation
          .mutateAsync({ conversation_id: conversationId, content })
          .then(async (result) => {
            attachExecution(result.execution_id, result.conversation_id);
            void queryClient.invalidateQueries({ queryKey: qk.messages(conversationId) });
          });
        return;
      }
      // No conversation yet: create one from the first message, then execute.
      void (async () => {
        try {
          const created = await api.post<{ id: string }>("/conversations", {
            title: truncate(content, 60),
            organization_id: activeOrg?.id,
            incognito: false,
          });
          const result = await startExecutionMutation.mutateAsync({
            conversation_id: created.id,
            content,
          });
          attachExecution(result.execution_id, result.conversation_id);
          void queryClient.invalidateQueries({ queryKey: ["conversations"] });
          router.push(`/chat/${created.id}`);
        } catch (error) {
          toast.error("Could not start conversation", { description: getErrorMessage(error) });
        }
      })();
    },
    [conversationId, startExecutionMutation, attachExecution, queryClient, router, activeOrg],
  );

  const handleCancel = useCallback(() => {
    if (!activeExecutionId) return;
    cancelMutation.mutate(activeExecutionId);
    socketRef.current?.cancel();
  }, [activeExecutionId, cancelMutation]);

  const openSource = useCallback((citation: Citation, all: Citation[]) => {
    setDrawerCitations(mergeCitations(all, [citation]));
    setSourceCitation(citation);
  }, []);

  // ── Derived ────────────────────────────────────────────────────────────────

  const messages = messagesQuery.data ?? [];
  const running = Boolean(runtime) && !isTerminalStatus(runtime?.status ?? "completed");
  const waitingClarification = Boolean(
    runtime && (runtime.status === "waiting_input" || runtime.waitingQuestion),
  );
  const clarification = waitingClarification && runtime?.waitingQuestion ? runtime.waitingQuestion : null;

  const showRuntimeBubble = useMemo(() => {
    if (!runtime) return false;
    if (!isTerminalStatus(runtime.status)) return true;
    if (runtime.status === "completed" && runtime.messageId) {
      return !messages.some((m) => m.id === runtime.messageId);
    }
    return false;
  }, [runtime, messages]);

  const conversation = conversationQuery.data;

  // Auto-scroll: follow streamed tokens / new messages like modern chatbots.
  // Sticks to the bottom unless the user deliberately scrolled up.
  const threadRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const streamedLength = runtime?.streamed?.length ?? 0;
  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    const onScroll = () => {
      pinnedToBottomRef.current =
        el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => {
    const el = threadRef.current;
    if (!el || !pinnedToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, streamedLength, conversationId, showRuntimeBubble]);

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* Conversation list — persistent on md+, sheet below */}
      <aside className="hidden w-72 shrink-0 border-r border-border md:flex md:flex-col">
        <ConversationList className="flex-1" />
      </aside>
      <Sheet open={mobileListOpen} onOpenChange={setMobileListOpen}>
        <SheetContent side="left" className="w-80 p-0" hideClose>
          <SheetTitle className="sr-only">Conversations</SheetTitle>
          <ConversationList className="h-full" />
        </SheetContent>
      </Sheet>

      {/* Thread column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 sm:px-4">
          <Button
            variant="ghost"
            size="sm"
            className="md:hidden"
            onClick={() => setMobileListOpen(true)}
          >
            <MessageSquarePlus className="h-4 w-4" />
            Chats
          </Button>
          <h2 className="min-w-0 flex-1 truncate text-sm font-medium">
            {conversationId ? (conversation ? conversation.title || "Untitled conversation" : "…") : "New conversation"}
          </h2>
          {conversation?.incognito && (
            <Badge
              variant="warning"
              className="shrink-0 gap-1 text-[11px]"
              title="Incognito — nothing is learned from this chat"
            >
              <EyeOff className="h-3 w-3" />
              Incognito
            </Badge>
          )}
          {conversation?.assistant_name && (
            <span className="hidden shrink-0 rounded-full bg-indigo-500/10 px-2 py-0.5 text-xs text-indigo-600 dark:text-indigo-400 sm:block">
              {conversation.assistant_name}
            </span>
          )}
          {/* Memories — user-level, available with or without an active conversation. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="My memories"
                onClick={() => setMemoriesOpen(true)}
              >
                <Brain className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>My memories</TooltipContent>
          </Tooltip>
          <Button
            variant="ghost"
            size="sm"
            className="xl:hidden"
            onClick={() => setConfigSheetOpen(true)}
          >
            <Settings2 className="h-4 w-4" />
            <span className="hidden sm:inline">Config</span>
          </Button>
          {!conversationId && (
            <Button variant="gradient" size="sm" onClick={() => setNewChatOpen(true)}>
              <Sparkles className="h-3.5 w-3.5" />
              New chat
            </Button>
          )}
        </div>

        {/* Messages */}
        <div ref={threadRef} className="min-h-0 flex-1 overflow-y-auto">
          {conversationId && messagesQuery.isPending ? (
            <ThreadSkeleton />
          ) : conversationId && messagesQuery.isError ? (
            <div className="mx-auto max-w-3xl px-4 py-8">
              <ErrorState
                error={messagesQuery.error}
                onRetry={() => void messagesQuery.refetch()}
                title="Could not load messages"
              />
            </div>
          ) : messages.length === 0 && !showRuntimeBubble ? (
            <div className="mx-auto flex h-full max-w-3xl items-center px-4">
              <EmptyState
                icon={Sparkles}
                title="Ask anything"
                description="Questions are answered from your authorized knowledge bases with citations, agent planning, and live execution tracing."
                className="w-full border-none bg-transparent"
              />
            </div>
          ) : (
            <div className="mx-auto w-full max-w-3xl space-y-7 px-4 py-6">
              {messages.map((message) =>
                message.role === "user" ? (
                  <UserMessage key={message.id} message={message} />
                ) : (
                  <AssistantMessage
                    key={message.id}
                    message={message}
                    executionId={resolveExecutionId(
                      messages,
                      message,
                      executionsItems,
                      runtime?.messageId ?? null,
                      activeExecutionId,
                    )}
                    onOpenSource={openSource}
                  />
                ),
              )}
              {showRuntimeBubble && runtime && (
                <PendingAssistantMessage runtime={runtime} onOpenSource={openSource} />
              )}
            </div>
          )}
        </div>

        {/* Clarification card — agent paused waiting for user input */}
        {clarification && activeExecutionId && (
          <div className="mx-auto w-full max-w-3xl px-4 pt-3">
            <ClarificationCard
              executionId={activeExecutionId}
              question={clarification.question}
              reason={clarification.reason}
              encounter={clarification.encounter}
              max={clarification.max}
              canStopAsking={clarification.canStopAsking}
            />
          </div>
        )}

        {/* Composer */}
        <Composer
          onSend={handleSend}
          onCancel={handleCancel}
          running={running && !waitingClarification}
          disabled={waitingClarification}
          disabledHint={
            waitingClarification ? "Waiting for your clarification — answer above to continue" : undefined
          }
          placeholder={
            conversationId
              ? undefined
              : "Start chatting — a conversation is created automatically"
          }
        />
      </div>

      {/* Config panel — persistent on xl, sheet below */}
      {conversationId ? (
        <>
          <aside className="hidden w-80 shrink-0 border-l border-border xl:block">
            <ConfigPanel conversationId={conversationId} className="h-full" />
          </aside>
          <Sheet open={configSheetOpen} onOpenChange={setConfigSheetOpen}>
            <SheetContent side="right" className="w-full p-0 sm:max-w-sm" hideClose>
              <SheetTitle className="sr-only">Configuration</SheetTitle>
              <ConfigPanel conversationId={conversationId} className="h-full" />
            </SheetContent>
          </Sheet>
        </>
      ) : (
        <aside className="hidden w-80 shrink-0 border-l border-border bg-muted/20 xl:flex xl:flex-col">
          <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
            <PanelRightOpen className="h-6 w-6 text-muted-foreground" />
            <p className="text-sm font-medium">Configuration panel</p>
            <p className="text-xs text-muted-foreground">
              Start a conversation to tune retrieval, agents, tools and generation settings.
            </p>
          </div>
        </aside>
      )}

      <SourceDrawer
        open={sourceCitation !== null}
        onOpenChange={(open) => !open && setSourceCitation(null)}
        citation={sourceCitation}
        citations={drawerCitations}
      />

      <NewChatDialog open={newChatOpen} onOpenChange={setNewChatOpen} />
      <MemoriesModal open={memoriesOpen} onOpenChange={setMemoriesOpen} />
    </div>
  );
}
