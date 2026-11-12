"""Execution event emitter: sequence via Redis INCR, persist to Postgres, mirror to Redis stream.

Events survive WebSocket disconnections (Postgres) and stream live (Redis).
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus_core.clients.redis_client import ExecutionEventStream, get_redis
from nexus_core.db import models
from nexus_core.logging import get_logger
from nexus_core.schemas.events import TERMINAL_EVENTS

log = get_logger(__name__)


class EventEmitter:
    def __init__(self, session: AsyncSession, execution_id: str):
        self.session = session
        self.execution_id = execution_id
        self.stream = ExecutionEventStream(get_redis())
        self._seq_key = f"events:seq:{execution_id}"

    async def emit(self, event_type: str, data: dict | None = None) -> int:
        try:
            redis = get_redis()
            seq = int(await redis.incr(self._seq_key))
            if seq == 1:
                await redis.expire(self._seq_key, 86400)
            envelope = {
                "v": 1, "type": event_type, "execution_id": self.execution_id,
                "seq": seq, "ts": datetime.now(UTC).isoformat(),
                "data": data or {},
            }
            # Persist (survives disconnects)
            self.session.add(models.ExecutionEvent(
                execution_id=uuid.UUID(self.execution_id),
                sequence_number=seq, event_type=event_type, payload=data or {}))
            await self.session.commit()
            # Mirror for live tail
            await self.stream.publish(self.execution_id, seq, envelope)
            return seq
        except Exception:
            log.exception("failed to emit event", extra={"event_type": event_type})
            return 0

    async def is_terminal_emitted(self) -> bool:
        rows = await self.session.scalars(
            select(models.ExecutionEvent).where(
                models.ExecutionEvent.execution_id == uuid.UUID(self.execution_id),
                models.ExecutionEvent.event_type.in_(TERMINAL_EVENTS)))
        return rows.first() is not None
