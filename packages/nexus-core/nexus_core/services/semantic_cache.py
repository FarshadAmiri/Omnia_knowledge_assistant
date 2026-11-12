"""Semantic response cache — Redis-backed, tenant-scoped.

Design
======
* Key space: ``semcache:{tenant_id}:{doc_version}`` — the ``doc_version`` is a
  per-tenant counter (``docver:{tenant_id}``) bumped on every document
  create/replace/delete/index event, so stale entries become unreachable the
  moment knowledge changes (no cross-tenant leakage, no manual invalidation).
* Lookup embeds the query once (the same vector is reused for retrieval),
  compares cosine similarity against cached query vectors (bounded scan, cap
  200 entries per key) and returns the best match above the threshold.
* Entries carry a TTL (default 7 days) and the model/config fingerprint so a
  config change doesn't serve mismatched answers.
* A hit still flows through the normal event pipeline (``cache.checked``),
  streamed to the user and marked in the UI — transparency over silent caching.
"""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime

from nexus_core.clients.redis_client import get_redis
from nexus_core.config import get_settings
from nexus_core.logging import get_logger

log = get_logger(__name__)

_MAX_ENTRIES = 200

try:
    from prometheus_client import Counter as _Counter

    CACHE_HITS = _Counter("nexus_cache_hits_total", "Semantic cache hits", ["tenant"])
    CACHE_MISSES = _Counter("nexus_cache_misses_total", "Semantic cache misses", ["tenant"])
except Exception:  # metrics disabled or duplicate registration in tests
    CACHE_HITS = CACHE_MISSES = None


def _ttl_seconds() -> int:
    return max(1, get_settings().semantic_cache_ttl_hours) * 3600


def _cosine(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b, strict=True))
    na = sum(x * x for x in a) ** 0.5
    nb = sum(y * y for y in b) ** 0.5
    if na == 0 or nb == 0:
        return 0.0
    return dot / (na * nb)


@dataclass
class CacheHit:
    query: str
    response: str
    similarity: float
    cached_at: str
    citations: list = None

    def __post_init__(self):
        if self.citations is None:
            self.citations = []


class SemanticCache:
    def __init__(self, tenant_id: str | uuid.UUID, model: str):
        self.tenant_id = str(tenant_id)
        self.model = model

    def _version_key(self) -> str:
        return f"docver:{self.tenant_id}"

    def _entries_key(self, version: int) -> str:
        return f"semcache:{self.tenant_id}:{version}"

    async def current_version(self) -> int:
        redis = get_redis()
        return int(await redis.get(self._version_key()) or 0)

    async def bump_version(self) -> int:
        """Invalidate all cached answers for this tenant (call on document changes)."""
        redis = get_redis()
        version = int(await redis.incr(self._version_key()))
        await redis.expire(self._version_key(), 30 * 24 * 3600)
        return version

    async def lookup(self, query_vector: list[float], threshold: float) -> CacheHit | None:
        try:
            redis = get_redis()
            version = await self.current_version()
            raw = await redis.get(self._entries_key(version))
            if not raw:
                return None
            entries = json.loads(raw)
            if not isinstance(entries, list):
                return None
            best: tuple[float, dict] | None = None
            for entry in entries[-_MAX_ENTRIES:]:
                if entry.get("model") != self.model:
                    continue
                similarity = _cosine(query_vector, entry.get("vector", []))
                if best is None or similarity > best[0]:
                    best = (similarity, entry)
            if best is None or best[0] < threshold:
                if CACHE_MISSES:
                    CACHE_MISSES.labels(self.tenant_id).inc()
                return None
            similarity, entry = best
            if CACHE_HITS:
                CACHE_HITS.labels(self.tenant_id).inc()
            return CacheHit(
                query=entry.get("query", ""),
                response=entry.get("response", ""),
                similarity=round(similarity, 4),
                cached_at=entry.get("created_at", ""),
                citations=entry.get("citations", []),
            )
        except Exception:
            log.exception("semantic cache lookup failed — treating as miss")
            return None

    async def store(self, query: str, query_vector: list[float], response: str, citations: list | None = None) -> None:
        try:
            redis = get_redis()
            version = await self.current_version()
            key = self._entries_key(version)
            raw = await redis.get(key)
            entries = json.loads(raw) if raw else []
            entries.append({
                "query": query[:1000],
                "vector": query_vector,
                "response": response[:20000],
                "citations": citations or [],
                "model": self.model,
                "created_at": datetime.now(UTC).isoformat(),
            })
            entries = entries[-_MAX_ENTRIES:]
            await redis.set(key, json.dumps(entries), ex=_ttl_seconds())
        except Exception:
            log.exception("semantic cache store failed — continuing without cache")
