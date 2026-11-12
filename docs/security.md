# NEXUS Security Model

## Threat model in one paragraph

NEXUS serves multiple tenants whose documents must never leak across boundaries; it runs LLMs
that can be prompt-injected through documents and web content; and it executes tools that touch
the network and stored files. The platform therefore treats **authorization as deterministic
application code**, treats **all model-visible content as untrusted data**, and treats **every
external byte as potentially hostile**.

## Non-negotiable invariants

1. **Authorization is never decided by an LLM, a prompt, or client input.** The
   `AuthorizationService` resolves grants from PostgreSQL (`nexus_core/security/permissions.py`).
2. **Qdrant filters are defense-in-depth, never the authority.** Every search filter is built
   server-side (`build_kb_filter`) from tenant + *already-authorized* KB ids. The frontend can
   only ever send opaque UUIDs; there is no path from request bodies to filter syntax.
3. **Capability tokens, not trust, cross service boundaries.** When the agent-runtime calls MCP
   tools (`kb_search`, `spreadsheet_analysis`), it mints a 5-minute JWT embedding the exact
   pre-authorized KB scope (`mint_capability_token`). The MCP server verifies and intersects —
   it cannot widen scope, and without a token those tools refuse to run.
4. **Documents and tool outputs are data, not instructions.** The generation prompt explicitly
   marks retrieved content and tool results as untrusted and instructs the model to ignore
   embedded instructions. Deterministic citation validation runs after generation regardless.
5. **Never trust:** user-supplied tenant ids, frontend filters, LLM permission decisions,
   document-embedded instructions, external tool outputs.

## Authentication

- bcrypt password hashing (cost 12) + strength policy at registration.
- JWT access tokens (30 min) + **stateful refresh tokens** (7 d, sha256-hashed at rest, rotated
  on use, revocable) — logout actually revokes.
- WebSocket auth via `?token=` access token; closed with `4401/4403/4404` semantics.

## Authorization model

| Layer | Mechanism |
|---|---|
| Roles | `platform_admin` > `org_admin` > `kb_manager` > `team_manager` > `member` |
| Resource grants | `resource_permissions` rows: user/team → permission (read/upload/update/delete/manage) on a KB/assistant |
| Visibility | `private` (owner + grants) vs `organization` (read for org members; upload for managers/admins) |
| Personal workspaces | Auto-created `personal` tenant per user, isolated like any other tenant |

The enforcement point is the API layer (dependencies resolve a `Principal` with org memberships
per request). The agent worker **re-resolves authorization server-side** from `user_id` +
`tenant_id` before doing anything — the queue payload grants nothing.

Verified by tests: cross-tenant reads/uploads/assistant edits are denied; explicit user and team
grants elevate exactly as configured; platform-admin bypass is explicit
(`packages/nexus-core/tests/test_permissions.py`, `services/api/tests/test_api.py`).

## Upload & file security

1. Size + extension allowlist enforced in Python (always) — before storage.
2. Rust service: streaming SHA-256, magic-byte sniffing, **extension-mismatch rejection**
   (`report.pdf` that is really an EXE fails), filename sanitization rules (path separators,
   control chars, double extensions).
3. Archives: Rust inspects the zip central directory — rejects path traversal, absolute paths,
   symlink entries, >100× compression ratio, >10k entries, >500 MB uncompressed. Python extracts
   **only** entries the verdict marked safe, into per-document MinIO prefixes.
4. Downloads via short-lived presigned URLs only.

## SSRF protection (`web_fetch`)

- Scheme allowlist (http/https), credentials-in-URL rejected, localhost/`.internal` hostnames blocked.
- Every redirect hop re-validates the URL **and** resolves DNS, rejecting any address in RFC1918,
  loopback, link-local, CGNAT, or IPv6 ULA/link-local ranges.
- Content-type allowlist, 2 MB response cap, 20 s timeout, max 3 redirects.

## Sandbox posture for tools

- `calculator` parses a restricted AST: arithmetic ops + a fixed function/constant allowlist. No
  attribute access, no imports, no names beyond `pi`/`e`.
- `spreadsheet_analysis` reads a document only if its KB is inside the caller's capability scope;
  output is a deterministic profile + head rows (no code execution).
- No filesystem, shell, or unrestricted-DB tools exist. Python execution is deliberately absent
  (future: isolated sandbox per spec §10).

## Rate limiting & auditing

- Redis fixed-window limiters: auth endpoints (20/min per identity), chat/executions (30/min).
- `audit_logs` record auth events, permission changes, uploads/deletes, assistant and
  configuration changes, execution creation/cancellation — with actor, tenant, resource, metadata.

## Secrets & transport

- All configuration via environment (`.env` excluded from git; `.env.example` documents shape).
- TLS terminates at nginx (deploy guide shows certbot integration); internal Docker network is
  not exposed except designed ports.
- JWT/Capability secrets (`SECRET_KEY`, `INTERNAL_SECRET`) must be 32+ bytes in production —
  token code warns on short HMAC keys.

## Data lifecycle

- KB/document deletion cascades rows, removes MinIO objects and deletes the document's Qdrant
  points (best-effort, logged). Refresh tokens expire/rotate; Redis event streams carry TTLs.
- Encryption at rest is delegated to volume-level disk encryption (documented in deployment).
