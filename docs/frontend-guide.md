# NEXUS Frontend Guide

Stack: **Next.js 15 (App Router, TS strict) + Tailwind CSS 3.4 + shadcn/ui-style components (Radix) + react-query v5 + zustand + react-markdown + recharts + lucide-react + next-themes + sonner**.

## Design language

- Dark-mode-first professional SaaS. Both themes must look complete.
- Neutrals: slate/zinc CSS variables (shadcn convention). Primary: indigo (`oklch/indigo-500`) with violet gradient accents reserved for brand moments (logo, primary buttons, active states).
- Font: Inter via `next/font/google`, fallback system stack. Monospace: JetBrains Mono for code/ids.
- Radii `--radius: 0.75rem`. Cards `border border-border bg-card`. Subtle shadows only on floating elements.
- Spacing rhythm 4/8; page max width for settings/forms `max-w-3xl`; chat max width `max-w-3xl mx-auto`.
- Every interactive state present: hover, focus-visible ring, disabled, loading (skeletons/spinners), empty (icon + explanation + CTA), error (retry CTA).

## App shell (authenticated)

- Left sidebar (w-64, collapsible to icons): brand "NEXUS" mark, then nav: Dashboard, Chat, Knowledge Bases, Assistants, Executions, Analytics, Administration (admin only), Settings.
- Topbar: breadcrumb-ish page title, org switcher (dropdown of memberships), theme toggle, user menu (profile info, logout).
- Sidebar collapses under `lg` into a sheet. Content scrolls independently.

## Pages

1. `/login`, `/register` — centered auth card over a subtle gradient/grid background; form validation; demo credentials hint on login (seeded users).
2. `/dashboard` — stat cards (KBs, documents, conversations, executions, tokens 30d), executions-by-status mini bar chart, daily usage area chart (recharts), top KBs list, recent executions list.
3. `/chat` and `/chat/[conversationId]` — the flagship page (see below).
4. `/knowledge` — KB grid (cards with stats + actions); `/knowledge/[id]` — tabs: Documents (table w/ upload, ingestion status chips, delete, reprocess, view chunks dialog), Permissions (grant table + add form), Settings (rename, delete KB).
5. `/assistants` — cards or table; create/edit dialog with system prompt textarea, KB multi-select (checkbox list), tools toggles.
6. `/executions` — table with status chips, filter by status; detail drawer/page showing configuration snapshot, event timeline (from `/executions/{id}/events`), sources list, token usage.
7. `/analytics` — usage charts + per-KB table (recharts).
8. `/admin` — tabs: Users (table, activate/deactivate), Audit Log (table), Organizations (create, members, teams).
9. `/settings` — profile (name), appearance (theme), API info (base URL, WS), about.

## Chat page (flagship)

- Three-region layout: conversation sidebar (list + "New chat" + search), message thread, right config panel (Sheet on small screens, persistent on xl).
- Composer: textarea autosize, Enter=send / Shift+Enter=newline, disabled while running, Cancel button while running.
- While running: show live execution status line (stage + message from `agent.status`), then streamed markdown. Render citations `[1]` style inline via the `citations.resolved` payload → clickable superscript chips that open a source drawer (filename, page, excerpt, score + link to KB document).
- "Execution inspector" collapsible section per assistant message (after completion, refetch events): classification, plan, retrieval stats, tool calls, evidence evaluation, timings, tokens.
- Config panel: Basic (KB multi-select limited to authorized KBs, retrieval mode select, toggles) / Advanced (all numeric sliders + toggles incl. agents + generation). Save via `PUT /conversations/{id}/configuration`.
- Assistant selection when creating a chat (assistant_id optional).

## Data layer

- `lib/api.ts`: typed fetch wrapper (JSON, error envelope unwrapping, auto-refresh on 401 once, `AbortSignal` support).
- react-query for all REST (stale times: lists 15s, detail 10s, disable during streaming where appropriate).
- `lib/ws.ts`: `ExecutionSocket` class — connect with `last_seq` from store, replay-merge events by seq, dedupe, exponential backoff reconnect (max 5), ping every 25s, terminal event → close. Zustand store per execution: status, stage, tokens (accumulated string), events (ring buffer 200), citations, usage.
- Auth store (zustand + localStorage persistence): user, tokens, memberships, active org. Router guard component.
- Types in `types/api.ts` mirroring docs/api-contract.md exactly.

## Quality bar

- No placeholder buttons; every control does something real.
- No `any` leaks: strict TS. ESLint next/core-web-vitals clean.
- Components in `components/ui/*` (shadcn-style: forwardRef, cn() util) and feature components under `components/` or co-located.
- Responsive from 375px width up.
