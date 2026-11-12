"""Embedding client — independent of the chat model (separate endpoint/model)."""

from __future__ import annotations

import asyncio

from openai import AsyncOpenAI

from nexus_core.config import get_settings
from nexus_core.logging import get_logger

log = get_logger(__name__)

_client: AsyncOpenAI | None = None


def _get_client() -> AsyncOpenAI:
    global _client
    if _client is None:
        settings = get_settings()
        _client = AsyncOpenAI(
            base_url=settings.embedding_base_url,
            api_key=settings.embedding_api_key or "sk-no-key-required",
            timeout=settings.embedding_timeout,
            max_retries=3,
        )
    return _client


async def embed_texts(texts: list[str]) -> list[list[float]]:
    """Embed a list of texts with batching and retries. Order is preserved."""
    settings = get_settings()
    if not texts:
        return []
    out: list[list[float]] = []
    batch_size = max(1, settings.embedding_batch_size)
    for i in range(0, len(texts), batch_size):
        batch = texts[i : i + batch_size]
        for attempt in range(3):
            try:
                response = await _get_client().embeddings.create(
                    model=settings.embedding_model,
                    input=batch,
                )
                data = sorted(response.data, key=lambda d: d.index)
                out.extend([d.embedding for d in data])
                break
            except Exception:
                if attempt == 2:
                    raise
                await asyncio.sleep(1.5 * (attempt + 1))
    return out


async def embed_query(text: str) -> list[float]:
    result = await embed_texts([text])
    return result[0]
