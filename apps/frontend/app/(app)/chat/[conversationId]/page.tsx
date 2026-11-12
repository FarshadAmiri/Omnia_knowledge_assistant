"use client";

import { Suspense } from "react";
import { useParams } from "next/navigation";
import { ChatPage } from "@/components/chat/chat-page";
import { Skeleton } from "@/components/ui/skeleton";

function ChatFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center">
      <div className="w-full max-w-md space-y-4 px-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
    </div>
  );
}

export default function ChatConversationPage() {
  const params = useParams<{ conversationId: string }>();
  return (
    <Suspense fallback={<ChatFallback />}>
      <ChatPage conversationId={params.conversationId} />
    </Suspense>
  );
}
