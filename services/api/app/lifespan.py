"""Application lifespan: connections, metrics, schema bootstrap."""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI

from nexus_core.clients import mq_close, minio_client
from nexus_core.clients.rabbitmq import connect as mq_connect
from nexus_core.clients.redis_client import close_redis, get_redis, init_redis
from nexus_core.clients.qdrant_client import close_qdrant, init_qdrant
from nexus_core.config import get_settings
from nexus_core.db import Base
from nexus_core.db.session import dispose_engine, get_engine, init_engine
from nexus_core.logging import get_logger, setup_logging

log = get_logger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    setup_logging(settings.log_level)
    log.info("starting nexus-api", extra={"environment": settings.environment})

    init_engine(settings.database_url, settings.db_pool_size, settings.db_max_overflow)
    init_redis(settings.redis_url)
    init_qdrant()

    # Dev/prod bootstrap: create schema idempotently (Alembic is wired for formal migrations;
    # see docs/database.md and ADR-0007 for the rationale).
    async with get_engine().begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    try:
        await minio_client.ensure_bucket()
    except Exception:
        log.warning("minio unavailable at startup (will retry on first upload)")

    try:
        await mq_connect(settings.rabbitmq_url)
    except Exception:
        log.warning("rabbitmq unavailable at startup (executions will fail until it is reachable)")

    _ = app
    yield

    await mq_close()
    await close_redis()
    await close_qdrant()
    await dispose_engine()
    log.info("nexus-api stopped")


def ensure_redis():
    return get_redis()
