"""Health/readiness endpoints + shared route imports."""

from __future__ import annotations

from fastapi import APIRouter
from sqlalchemy import text

from nexus_core.clients import minio_client, model_health
from nexus_core.clients.rabbitmq import _channel as _mq_channel  # noqa: F401 (connection state)
from nexus_core.clients.redis_client import get_redis
from nexus_core.clients.qdrant_client import get_qdrant
from nexus_core.config import get_settings
from nexus_core.db.session import get_engine

router = APIRouter()


@router.get("/healthz")
async def healthz() -> dict:
    return {"status": "ok"}


@router.get("/readyz")
async def readyz() -> dict:
    checks: dict[str, bool] = {}
    settings = get_settings()

    try:
        async with get_engine().connect() as conn:
            await conn.execute(text("SELECT 1"))
        checks["postgres"] = True
    except Exception:
        checks["postgres"] = False

    try:
        await get_redis().ping()
        checks["redis"] = True
    except Exception:
        checks["redis"] = False

    try:
        await get_qdrant().get_collections()
        checks["qdrant"] = True
    except Exception:
        checks["qdrant"] = False

    try:
        from nexus_core.clients.rabbitmq import _channel

        checks["rabbitmq"] = _channel is not None and not _channel.is_closed
    except Exception:
        checks["rabbitmq"] = False

    try:
        await minio_client.ensure_bucket()
        checks["minio"] = True
    except Exception:
        checks["minio"] = False

    try:
        checks["llm"] = await model_health()
    except Exception:
        checks["llm"] = False

    _ = settings
    return {"status": "ok" if all(checks.values()) else "degraded", "checks": checks}
