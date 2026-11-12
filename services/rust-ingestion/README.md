# rust-ingestion — NEXUS ingestion-support service

A small, focused Rust + Axum microservice that performs the **CPU-sensitive and
security-sensitive** parts of file ingestion for the NEXUS platform:

1. **Fingerprinting** — streaming SHA-256 hashing plus magic-byte sniffing of an
   upload, independent of the filename the uploader claims.
2. **Validation** — deterministic policy checks on a file's filename, size and
   extension before anything is stored.
3. **Archive inspection** — metadata-only safety analysis of zip archives
   (path traversal, symlinks, zip bombs, duplicate paths).

It deliberately does **not** parse documents. Content extraction stays in the
Python ingestion worker; this service decides whether a payload may proceed.
Everything here is either CPU-bound (hashing) or a cheap safety gate, which is
exactly the work a systems language should own: predictable memory behavior
while hashing multi-hundred-MB uploads, memory safety in code that parses
untrusted binary formats, and no GC pauses under concurrent load.

## Endpoints

| Method | Path                      | Auth              | Request body            | Response                    |
|--------|---------------------------|-------------------|-------------------------|-----------------------------|
| GET    | `/healthz`                | none              | —                       | `{"status":"ok"}`           |
| POST   | `/internal/fingerprint`   | `X-Internal-Token`| raw bytes (octet-stream)| `FingerprintResponse`       |
| POST   | `/internal/validate`      | `X-Internal-Token`| `application/json`      | `ValidateResponse`          |
| POST   | `/internal/inspect/archive`| `X-Internal-Token`| raw zip bytes          | `ArchiveInspectionResponse` |

Errors always use one envelope (with matching HTTP status):

```json
{ "error": { "code": "...", "message": "..." } }
```

Codes: `unauthorized` (401), `payload_too_large` (413), `validation_error`
(400), `internal_error` (500).

### `POST /internal/fingerprint?filename=report.pdf`

Body is the raw file. It is streamed chunk-by-chunk: the SHA-256 state is
updated per chunk and only the first 512 bytes are retained for magic sniffing,
so memory use is constant regardless of file size.

```json
{
  "sha256": "…64 hex chars…",
  "size": 12345,
  "sniffed_mime": "application/pdf",
  "declared_mime": "application/pdf",
  "extension_mismatch": false,
  "is_archive": false,
  "detected_kind": "pdf"
}
```

`detected_kind` is one of `empty`, `pdf`, `zip`, `gzip`, `tar`, `png`, `jpeg`,
`text`, `binary`. Office formats (docx/xlsx/pptx/odt/epub) are ZIP containers
and are reported as `zip` — distinguishing them requires reading inside the
container, which is left to the caller. `extension_mismatch` only fires when
the extension makes a promise the magic bytes contradict (e.g. a `.pdf` that is
actually a zip); unknown extensions and empty payloads never mismatch.

### `POST /internal/validate`

```json
{
  "filename": "report.pdf",
  "size": 12345,
  "mime_type": "application/pdf",
  "allowed_extensions": ["pdf", "docx"],
  "max_size_mb": 100
}
```

Only `filename` and `size` are required. `max_size_mb` defaults to 100;
`allowed_extensions` is optional (when absent, no extension check runs).

```json
{ "allowed": false, "reasons": ["filename looks like a double-extension disguise ('report.pdf.exe'); the final extension should be the only one"] }
```

Rules:

* **size** — `size` must not exceed `max_size_mb` (or the 100 MB default).
* **sanitization** — no path separators (`/`, `\`), no control characters, not
  hidden (no leading dot), not empty after trimming, ≤ 255 bytes, no trailing
  dot/space (Windows strips those), stem not a reserved Windows device name.
* **extension allowlist** — if provided, the filename must carry one of the
  listed extensions (case-insensitive, leading dots ignored).
* **double-extension disguise** — a multi-extension filename containing an
  executable/script extension in a non-final segment (`report.pdf.exe`,
  `invoice.exe.pdf`) is rejected. Benign chains (`archive.tar.gz`) pass.
* **MIME cross-check** — a declared `mime_type` that contradicts the filename
  extension (other than `application/octet-stream`, i.e. "unknown") is flagged.

The endpoint always answers `200` — the decision itself is the payload.

### `POST /internal/inspect/archive`

Body is a zip archive. It is parsed from the **central directory only — nothing
is ever decompressed**. Response:

```json
{
  "safe": false,
  "reasons": ["1 entries failed safety checks"],
  "total_entries": 1,
  "total_uncompressed_bytes": 1048576,
  "max_compression_ratio": 1002.3,
  "entries": [
    {
      "path": "../evil.txt",
      "size": 1048576,
      "compressed_size": 1046,
      "is_dir": false,
      "safe": false,
      "flags": ["traversal", "high_compression_ratio"]
    }
  ],
  "inspected_at": "2026-11-08T12:00:00+00:00"
}
```

Safety rules (any violation makes `safe: false`):

* entry paths that are absolute (`/…`), contain backslashes, contain `..`
  segments, look like Windows drive letters (`C:…`), or contain NUL bytes;
* entries whose stored Unix mode marks them as **symlinks**;
* per-entry declared compression ratio > 100 (when compressed size > 0);
* duplicate entry paths;
* declared total uncompressed size > `ARCHIVE_MAX_UNCOMPRESSED_MB`;
* more than **10 000 entries** (refused without enumeration — the `entries`
  list is then empty and the reason explains why).

A body that is not a valid zip at all is rejected with
`validation_error` (HTTP 400).

## Environment variables

| Variable                       | Default                      | Meaning |
|--------------------------------|------------------------------|---------|
| `PORT`                         | `8090`                       | TCP port to bind (0.0.0.0). |
| `INTERNAL_TOKEN`               | *required*                   | Shared secret checked in constant time against `X-Internal-Token`. The process refuses to start without it. |
| `MAX_BODY_MB`                  | `512`                        | Hard cap for any request body. |
| `ARCHIVE_MAX_UNCOMPRESSED_MB`  | `500`                        | Cap on declared uncompressed content of an inspected archive. |
| `RUST_LOG`                     | `info,rust_ingestion=debug`  | `tracing_subscriber` filter. |

Additional hard limits (code constants, not env): `MAX_ARCHIVE_ENTRIES = 10000`,
`MAX_COMPRESSION_RATIO = 100`. Requests time out after 30 s
(`tower_http::TimeoutLayer`).

## Security posture

* **Streaming, bounded memory.** Fingerprinting never buffers the upload: it
  hashes frames as they arrive and keeps a 512-byte sniffing prefix. Archive
  and JSON bodies are collected chunk-wise with the limit enforced per chunk —
  a too-large upload is rejected with `payload_too_large` as soon as it crosses
  the boundary, never after buffering.
* **Constant-time auth.** The internal token is compared with a
  length-checked constant-time equality; `/internal/*` is gated by a
  `route_layer`, while `/healthz` stays public for probes.
* **Zip-bomb defense before extraction.** Declared compression ratios, declared
  total uncompressed size, entry counts, and duplicate paths are all checked
  from the central directory. Entry names are analyzed *as stored* (the crate
  returns them unsanitized), so traversal (`../`), absolute paths, UNC-style
  backslash paths, drive letters and symlink entries cannot slip through a
  sanitizing layer by accident.
* **Defense in depth.** Sizes and ratios in a zip are *self-reported* by the
  archive; a crafted file can lie. This endpoint is a pre-filter: the
  downstream extractor must still enforce real byte counters and per-entry
  caps while writing files.
* **Memory safety.** All parsing of untrusted binary formats happens in safe
  Rust via the `zip` crate; no `unsafe` blocks exist in this service.

## Running

```bash
# local
cargo run   # INTERNAL_TOKEN=... PORT=8090 ./target/debug/rust-ingestion

# docker
docker build -t nexus/rust-ingestion .
docker run --rm -p 8090:8090 -e INTERNAL_TOKEN=change-me nexus/rust-ingestion

# smoke test
curl -s http://localhost:8090/healthz
curl -s -X POST "http://localhost:8090/internal/fingerprint?filename=report.pdf" \
     -H "X-Internal-Token: change-me" \
     -H "Content-Type: application/octet-stream" \
     --data-binary @report.pdf
```

## Development

```bash
cargo test            # unit tests (per module) + integration tests (tests/)
cargo clippy          # keep the request paths clean
```

The integration tests drive the real router through
`tower::ServiceExt::oneshot` — no listener is spawned.

Note on reproducibility: no `Cargo.lock` is committed yet (this service was
authored without a local toolchain). Generate it with the first
`cargo build`/`cargo generate-lockfile` and commit it; the Dockerfile then
benefits from the generated lockfile automatically.

## Layout

```
src/
  main.rs        entrypoint: env config, tracing, tokio listener, axum::serve
  lib.rs         module tree (library target, used by tests)
  state.rs       AppState { internal_token, limits }
  error.rs       ApiError → JSON error envelope
  auth.rs        X-Internal-Token middleware (constant-time compare)
  extract.rs     body helpers: bounded streaming collect, JSON body parse
  fingerprint.rs POST /internal/fingerprint   (+ magic-sniffing unit tests)
  validate.rs    POST /internal/validate     (+ rule-matrix unit tests)
  archive.rs     POST /internal/inspect/archive (+ zip-safety unit tests)
  routes.rs      router assembly + /healthz
tests/
  integration.rs auth, fingerprint, validate, archive over oneshot()
```
