"""Reranker client for TEI / Jina / Cohere-style ``/rerank`` endpoints.

Falls back to a graceful no-op when no endpoint is configured, so retrieval
pipelines never break because of an optional stage.
"""

from __future__ import annotations

import httpx

from nexus_core.config import get_settings
from nexus_core.logging import get_logger

log = get_logger(__name__)


async def rerank(query: str, documents: list[str], top_n: int | None = None) -> list[float] | None:
    """Returns relevance scores aligned to `documents`, or None if reranking unavailable."""
    settings = get_settings()
    if not settings.reranker_base_url or not documents:
        return None
    payload = {"query": query, "documents": documents, "model": settings.reranker_model, "top_n": top_n or len(documents)}
    headers = {"Content-Type": "application/json"}
    if settings.reranker_api_key:
        headers["Authorization"] = f"Bearer {settings.reranker_api_key}"
    try:
        async with httpx.AsyncClient(timeout=settings.reranker_timeout) as client:
            response = await client.post(
                settings.reranker_base_url.rstrip("/") + "/rerank", json=payload, headers=headers
            )
            response.raise_for_status()
            body = response.json()
    except Exception:
        log.exception("reranker call failed — continuing without reranking")
        return None

    # Normalise across TEI/Jina/Cohere response shapes
    if isinstance(body, dict) and "results" in body:
        scores = [0.0] * len(documents)
        for item in body["results"]:
            scores[int(item["index"])] = float(item.get("relevance_score", 0.0))
        return scores
    if isinstance(body, list) and body and isinstance(body[0], dict) and "index" in body[0]:
        scores = [0.0] * len(documents)
        for item in body:
            scores[int(item["index"])] = float(item.get("score", 0.0))
        return scores
    return None
