"""Redis: cache, ephemeral event streams, rate limiting, coordination."""

from __future__ import annotations

import json
from typing import Any

import redis.asyncio as aioredis

_client: aioredis.Redis | None = None


def init_redis(url: str) -> aioredis.Redis:
    global _client
    _client = aioredis.from_url(url, decode_responses=True)
    return _client


def get_redis() -> aioredis.Redis:
    if _client is None:
        raise RuntimeError("Redis not initialised — call init_redis() first")
    return _client


async def close_redis() -> None:
    global _client
    if _client is not None:
        await _client.aclose()
    _client = None


class ExecutionEventStream:
    """Redis stream mirror of persisted execution events (fast replay + live tail)."""

    def __init__(self, redis: aioredis.Redis):
        self.redis = redis

    @staticmethod
    def key(execution_id: str) -> str:
        return f"events:execution:{execution_id}"

    @staticmethod
    def control_channel(execution_id: str) -> str:
        return f"control:execution:{execution_id}"

    @staticmethod
    def cancel_flag(execution_id: str) -> str:
        return f"execution:{execution_id}:cancelled"

    async def publish(self, execution_id: str, seq: int, envelope: dict[str, Any]) -> None:
        await self.redis.xadd(
            self.key(execution_id),
            {"seq": seq, "event": json.dumps(envelope, ensure_ascii=False)},
            maxlen=2000,
            approximate=True,
        )

    async def replay(self, execution_id: str, after_seq: int = 0) -> list[dict[str, Any]]:
        rows = await self.redis.xrange(self.key(execution_id), min="-", max="+")
        out: list[dict[str, Any]] = []
        for _id, fields in rows:
            seq = int(fields.get("seq", 0))
            if seq > after_seq:
                out.append(json.loads(fields["event"]))
        return out

    async def signal_cancel(self, execution_id: str) -> None:
        await self.redis.set(self.cancel_flag(execution_id), "1", ex=3600)
        await self.redis.publish(self.control_channel(execution_id), json.dumps({"type": "cancel"}))

    async def is_cancelled(self, execution_id: str) -> bool:
        return bool(await self.redis.exists(self.cancel_flag(execution_id)))

    async def trim(self, execution_id: str, ttl_seconds: int = 86400) -> None:
        await self.redis.expire(self.key(execution_id), ttl_seconds)


class RateLimiter:
    """Fixed-window rate limiter keyed by (bucket, subject)."""

    def __init__(self, redis: aioredis.Redis):
        self.redis = redis

    async def check(self, bucket: str, subject: str, limit_per_minute: int) -> bool:
        key = f"ratelimit:{bucket}:{subject}"
        count = await self.redis.incr(key)
        if count == 1:
            await self.redis.expire(key, 60)
        return count <= limit_per_minute
