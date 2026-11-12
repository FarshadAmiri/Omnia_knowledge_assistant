"""HTTP client for the Rust ingestion-support service (fingerprint/validate/inspect).

The service is optional: when disabled or unreachable, callers fall back to
Python-side checks so ingestion is never blocked by an auxiliary component.
"""

from __future__ import annotations

import httpx

from nexus_core.config import get_settings
from nexus_core.logging import get_logger

log = get_logger(__name__)


class RustServiceUnavailable(Exception):
    pass


async def _post(path: str, content: bytes | None = None, json_body: dict | None = None, params: dict | None = None) -> dict:
    settings = get_settings()
    if not settings.rust_service_enabled:
        raise RustServiceUnavailable("Rust service disabled")
    try:
        async with httpx.AsyncClient(timeout=60) as client:
            response = await client.post(
                settings.rust_service_url.rstrip("/") + path,
                content=content,
                json=json_body,
                params=params,
                headers={"X-Internal-Token": settings.rust_service_token, "Content-Type": "application/octet-stream"},
            )
            response.raise_for_status()
            return response.json()
    except Exception as exc:
        raise RustServiceUnavailable(str(exc)) from exc


async def fingerprint(filename: str, data: bytes) -> dict:
    return await _post("/internal/fingerprint", content=data, params={"filename": filename})


async def validate_file(filename: str, size: int, allowed_extensions: list[str], max_size_mb: int) -> dict:
    return await _post(
        "/internal/validate",
        json_body={"filename": filename, "size": size, "allowed_extensions": allowed_extensions, "max_size_mb": max_size_mb},
    )


async def inspect_archive(data: bytes) -> dict:
    return await _post("/internal/inspect/archive", content=data)
