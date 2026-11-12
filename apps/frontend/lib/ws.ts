"use client";

import { wsBaseUrl, TERMINAL_EVENT_TYPES } from "@/lib/constants";
import { useAuthStore } from "@/stores/auth";
import { tryRefreshTokens } from "@/lib/api";
import type { WsEnvelope } from "@/types/api";

/**
 * ExecutionSocket — WebSocket client for /ws/executions/{id} per ws-protocol.md.
 *
 * - Auth via `token` query param (always reads the freshest token on connect).
 * - Replays from `last_seq` (max seq seen); de-duplicates by seq.
 * - Exponential backoff reconnect (max 5 attempts) with jitter.
 * - Client ping every 25s; terminal event closes the socket.
 * - On close code 4401 (expired token), tries one token refresh then reconnects.
 */

export type ExecutionSocketStatus = "connecting" | "open" | "closed";

export type ExecutionSocketOptions = {
  executionId: string;
  lastSeq?: number;
  onEnvelope: (env: WsEnvelope) => void;
  onStatus?: (status: ExecutionSocketStatus, detail?: { code?: number }) => void;
};

const MAX_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 600;
const MAX_BACKOFF_MS = 8_000;
const PING_INTERVAL_MS = 25_000;

export class ExecutionSocket {
  private ws: WebSocket | null = null;
  private maxSeq: number;
  private attempts = 0;
  private manualClose = false;
  private terminal = false;
  private refreshTried = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly options: ExecutionSocketOptions;

  constructor(options: ExecutionSocketOptions) {
    this.options = options;
    this.maxSeq = options.lastSeq ?? 0;
  }

  get currentSeq(): number {
    return this.maxSeq;
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect(): void {
    this.manualClose = false;
    const token = useAuthStore.getState().tokens?.access_token;
    if (!token) {
      this.options.onStatus?.("closed", { code: 4401 });
      return;
    }

    this.options.onStatus?.("connecting");
    const url =
      `${wsBaseUrl()}/executions/${this.options.executionId}` +
      `?token=${encodeURIComponent(token)}&last_seq=${this.maxSeq}`;

    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = socket;

    socket.onopen = () => {
      this.attempts = 0;
      this.refreshTried = false;
      this.options.onStatus?.("open");
      this.startPing();
    };

    socket.onmessage = (event: MessageEvent) => this.handleMessage(event);

    socket.onerror = () => {
      // A close event always follows an error; nothing to do here.
    };

    socket.onclose = (event: CloseEvent) => this.handleClose(event);
  }

  /** Equivalent to POST /executions/{id}/cancel (best effort). */
  cancel(): void {
    this.sendJson({ type: "cancel" });
  }

  close(): void {
    this.manualClose = true;
    this.stopTimers();
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      try {
        this.ws.close(1000, "client-close");
      } catch {
        // ignore
      }
    }
    this.ws = null;
  }

  private sendJson(payload: { type: string }): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(payload));
      } catch {
        // ignore send failures
      }
    }
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => this.sendJson({ type: "ping" }), PING_INTERVAL_MS);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private stopTimers(): void {
    this.stopPing();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private handleMessage(event: MessageEvent): void {
    let env: WsEnvelope;
    try {
      env = JSON.parse(String(event.data)) as WsEnvelope;
    } catch {
      return;
    }
    // Keepalive pong carries no seq.
    if (env.type === "pong") return;

    if (typeof env.seq === "number") {
      if (env.seq <= this.maxSeq) return; // duplicate (already applied)
      this.maxSeq = env.seq;
    }

    this.options.onEnvelope(env);

    if (TERMINAL_EVENT_TYPES.has(env.type)) {
      this.terminal = true;
      this.close();
    }
  }

  private handleClose(event: CloseEvent): void {
    this.stopTimers();
    this.ws = null;

    if (this.manualClose || this.terminal) {
      this.options.onStatus?.("closed");
      return;
    }

    // Auth failures: 4401 unauthorized, 4403 forbidden, 4404 not found.
    if (event.code === 4401 && !this.refreshTried) {
      this.refreshTried = true;
      void tryRefreshTokens().then((ok) => {
        if (ok) this.scheduleReconnect();
        else this.options.onStatus?.("closed", { code: event.code });
      });
      return;
    }
    if (event.code === 4403 || event.code === 4404) {
      this.options.onStatus?.("closed", { code: event.code });
      return;
    }

    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.manualClose || this.terminal) return;
    this.attempts += 1;
    if (this.attempts > MAX_ATTEMPTS) {
      this.options.onStatus?.("closed");
      return;
    }
    const backoff = Math.min(BASE_BACKOFF_MS * 2 ** (this.attempts - 1), MAX_BACKOFF_MS);
    const jitter = Math.random() * 250;
    this.reconnectTimer = setTimeout(() => this.connect(), backoff + jitter);
  }
}
