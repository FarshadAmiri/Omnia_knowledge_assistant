"""Safe archive expansion (ZIP) gated by the Rust service's inspection verdict.

The Rust service is the authority on zip-safety (traversal, bombs, symlinks).
This module only extracts entries the verdict marks `safe` — defense never
relies on Python-side parsing alone.
"""

from __future__ import annotations

import io
import zipfile
from dataclasses import dataclass

from nexus_core.clients import rust_service
from nexus_core.logging import get_logger

log = get_logger(__name__)

MAX_EXTRACT_BYTES = 200 * 1024 * 1024  # absolute cap across all entries
MAX_ENTRIES = 200


@dataclass
class ArchiveEntry:
    filename: str
    data: bytes


class ArchiveRejected(Exception):
    pass


async def expand_archive(data: bytes, source_filename: str) -> list[ArchiveEntry]:
    """Inspect via Rust, then extract safe entries. Raises ArchiveRejected on unsafe archives."""
    try:
        verdict = await rust_service.inspect_archive(data)
    except rust_service.RustServiceUnavailable as exc:
        raise ArchiveRejected(
            "Archive processing requires the rust-ingestion service (enable RUST_SERVICE_ENABLED)"
        ) from exc

    if not verdict.get("safe", False):
        raise ArchiveRejected(f"Archive rejected: {', '.join(verdict.get('reasons', ['unsafe']) or ['unsafe'])}")

    entries: list[ArchiveEntry] = []
    total = 0
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            name = info.filename
            if name.lower().endswith(".zip"):
                continue  # no nested archives in v1
            total += info.file_size
            if total > MAX_EXTRACT_BYTES:
                raise ArchiveRejected("Archive exceeds extraction budget")
            if len(entries) >= MAX_ENTRIES:
                break
            try:
                payload = zf.read(info)
            except (zipfile.BadZipFile, RuntimeError, NotImplementedError) as exc:
                log.warning("skipping archive entry", extra={"entry": name, "error": str(exc)})
                continue
            entries.append(ArchiveEntry(filename=f"{source_filename}/{name}", data=payload))
    return entries
