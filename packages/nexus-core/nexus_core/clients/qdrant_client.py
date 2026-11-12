"""Qdrant wrapper: collection management, upsert, dense/sparse/hybrid search.

Collection strategy
===================
* One shared Qdrant deployment; collections are grouped per embedding profile
  (compatible dimensionality): ``{prefix}e{profile_id}``.
* Tenant/KB isolation is enforced with payload indexes + server-built filters.
  Authorization is resolved in PostgreSQL — Qdrant filters are defense-in-depth,
  never the authority (see docs/security.md).
* Sparse leg uses a named sparse vector with the server-side IDF modifier,
  giving BM25-like lexical search without external models.
* Hybrid fusion is a weighted Reciprocal Rank Fusion computed here so that
  ``hybrid_alpha`` genuinely trades off dense vs sparse weight.
"""

from __future__ import annotations

import re
import uuid
from typing import Any

from qdrant_client import AsyncQdrantClient, models as qm

from nexus_core.config import get_settings
from nexus_core.logging import get_logger
from nexus_core.schemas.common import RetrievedChunk

log = get_logger(__name__)

DENSE_VECTOR = "dense"
SPARSE_VECTOR = "sparse"
_RRF_K = 60

_client: AsyncQdrantClient | None = None


def init_qdrant() -> AsyncQdrantClient:
    global _client
    settings = get_settings()
    _client = AsyncQdrantClient(url=settings.qdrant_url, api_key=settings.qdrant_api_key or None, timeout=30)
    return _client


def get_qdrant() -> AsyncQdrantClient:
    if _client is None:
        raise RuntimeError("Qdrant not initialised — call init_qdrant() first")
    return _client


async def close_qdrant() -> None:
    global _client
    if _client is not None:
        await _client.close()
    _client = None


def collection_name_for_profile(profile_id: str | uuid.UUID) -> str:
    settings = get_settings()
    return f"{settings.qdrant_collection_prefix}e{str(profile_id).replace('-', '')}"


async def ensure_collection(profile_id: str | uuid.UUID) -> str:
    client = get_qdrant()
    settings = get_settings()
    name = collection_name_for_profile(profile_id)
    if await client.collection_exists(name):
        return name
    await client.create_collection(
        collection_name=name,
        vectors_config={
            DENSE_VECTOR: qm.VectorParams(size=settings.embedding_dimensions, distance=qm.Distance.COSINE)
        },
        sparse_vectors_config={
            SPARSE_VECTOR: qm.SparseVectorParams(modifier=qm.Modifier.IDF)
        },
    )
    for field, schema in (
        ("tenant_id", qm.PayloadSchemaType.KEYWORD),
        ("knowledge_base_id", qm.PayloadSchemaType.KEYWORD),
        ("document_id", qm.PayloadSchemaType.KEYWORD),
        ("document_version", qm.PayloadSchemaType.INTEGER),
        ("visibility", qm.PayloadSchemaType.KEYWORD),
        ("language", qm.PayloadSchemaType.KEYWORD),
    ):
        await client.create_payload_index(collection_name=name, field_name=field, field_schema=schema)
    log.info("created qdrant collection", extra={"collection": name})
    return name


async def delete_collection(profile_id: str | uuid.UUID) -> None:
    client = get_qdrant()
    name = collection_name_for_profile(profile_id)
    if await client.collection_exists(name):
        await client.delete_collection(name)


def build_kb_filter(tenant_id: str, kb_ids: list[str], document_ids: list[str] | None = None) -> qm.Filter:
    """Server-built filter. NEVER constructed from raw frontend input."""
    must: list[qm.Condition] = [
        qm.FieldCondition(key="tenant_id", match=qm.MatchValue(value=tenant_id)),
        qm.FieldCondition(key="knowledge_base_id", match=qm.MatchAny(any=kb_ids)),
    ]
    if document_ids:
        must.append(qm.FieldCondition(key="document_id", match=qm.MatchAny(any=document_ids)))
    return qm.Filter(must=must)


async def upsert_chunks(
    profile_id: str | uuid.UUID,
    points: list[tuple[str, list[float], dict[str, Any], dict[int, float] | None]],
) -> int:
    """points: list of (chunk_id, dense_vector, payload, sparse_map token->weight)."""
    client = get_qdrant()
    name = collection_name_for_profile(profile_id)
    qpoints: list[qm.PointStruct] = []
    for chunk_id, dense, payload, sparse in points:
        vector: dict[str, Any] = {DENSE_VECTOR: dense}
        if sparse:
            vector[SPARSE_VECTOR] = qm.SparseVector(indices=list(sparse.keys()), values=list(sparse.values()))
        qpoints.append(qm.PointStruct(id=chunk_id, vector=vector, payload=payload))
    for i in range(0, len(qpoints), 200):
        await client.upsert(collection_name=name, points=qpoints[i : i + 200], wait=True)
    return len(qpoints)


async def delete_document_points(profile_id: str | uuid.UUID, document_id: str) -> None:
    client = get_qdrant()
    name = collection_name_for_profile(profile_id)
    if not await client.collection_exists(name):
        return
    await client.delete(
        collection_name=name,
        points_selector=qm.FilterSelector(filter=qm.Filter(must=[qm.FieldCondition(key="document_id", match=qm.MatchValue(value=document_id))])),
        wait=True,
    )


async def _search_dense(
    profile_id: str | uuid.UUID,
    tenant_id: str,
    kb_ids: list[str],
    query_vector: list[float],
    top_k: int,
    score_threshold: float,
    document_ids: list[str] | None = None,
) -> list[tuple[str, float, dict[str, Any]]]:
    client = get_qdrant()
    name = collection_name_for_profile(profile_id)
    response = await client.query_points(
        collection_name=name,
        query=query_vector,
        using=DENSE_VECTOR,
        limit=top_k,
        with_payload=True,
        score_threshold=score_threshold if score_threshold > 0 else None,
        query_filter=build_kb_filter(tenant_id, kb_ids, document_ids),
    )
    return [(str(p.id), float(p.score), dict(p.payload or {})) for p in response.points]


async def _search_sparse(
    profile_id: str | uuid.UUID,
    tenant_id: str,
    kb_ids: list[str],
    query_sparse: dict[int, float],
    top_k: int,
    document_ids: list[str] | None = None,
) -> list[tuple[str, float, dict[str, Any]]]:
    if not query_sparse:
        return []
    client = get_qdrant()
    name = collection_name_for_profile(profile_id)
    response = await client.query_points(
        collection_name=name,
        query=qm.SparseVector(indices=list(query_sparse.keys()), values=list(query_sparse.values())),
        using=SPARSE_VECTOR,
        limit=top_k,
        with_payload=True,
        query_filter=build_kb_filter(tenant_id, kb_ids, document_ids),
    )
    return [(str(p.id), float(p.score), dict(p.payload or {})) for p in response.points]


async def hybrid_search(
    profile_id: str | uuid.UUID,
    tenant_id: str,
    kb_ids: list[str],
    query_vector: list[float],
    query_sparse: dict[int, float],
    top_k: int,
    hybrid_alpha: float = 0.5,
    score_threshold: float = 0.0,
    document_ids: list[str] | None = None,
) -> list[tuple[str, float, dict[str, Any]]]:
    """Weighted RRF fusion: score = alpha * w(dense_rank) + (1-alpha) * w(sparse_rank)."""
    import asyncio

    dense_task = _search_dense(profile_id, tenant_id, kb_ids, query_vector, top_k * 2, 0.0, document_ids)
    sparse_task = _search_sparse(profile_id, tenant_id, kb_ids, query_sparse, top_k * 2, document_ids)
    dense_hits, sparse_hits = await asyncio.gather(dense_task, sparse_task)

    fused: dict[str, float] = {}
    payloads: dict[str, dict[str, Any]] = {}
    for rank, (chunk_id, _score, payload) in enumerate(dense_hits):
        fused[chunk_id] = fused.get(chunk_id, 0.0) + hybrid_alpha * (1.0 / (_RRF_K + rank + 1))
        payloads[chunk_id] = payload
    for rank, (chunk_id, _score, payload) in enumerate(sparse_hits):
        fused[chunk_id] = fused.get(chunk_id, 0.0) + (1.0 - hybrid_alpha) * (1.0 / (_RRF_K + rank + 1))
        payloads.setdefault(chunk_id, payload)

    ranked = sorted(fused.items(), key=lambda kv: kv[1], reverse=True)[:top_k]
    return [(chunk_id, score, payloads[chunk_id]) for chunk_id, score in ranked]


_TOKEN_RE = re.compile(r"[a-zA-Z0-9_]{2,}")


def tokenize_for_sparse(text: str) -> list[str]:
    """Simple, deterministic tokenizer shared by indexing and query paths."""
    return [t.lower() for t in _TOKEN_RE.findall(text)]


def hash_token(token: str) -> int:
    """Stable 32-bit token id (must match on index and query side)."""
    import hashlib

    return int.from_bytes(hashlib.md5(token.encode("utf-8")).digest()[:4], "big")


def build_sparse_map(text: str) -> dict[int, float]:
    """Token frequency map used for the sparse leg (IDF applied server-side by Qdrant)."""
    tokens = tokenize_for_sparse(text)
    sparse: dict[int, float] = {}
    for token in tokens:
        sparse[hash_token(token)] = sparse.get(hash_token(token), 0.0) + 1.0
    # Sublinear term frequency to damp very common tokens within a chunk
    return {tid: (1.0 + (tf - 1.0) * 0.5) ** 1.2 for tid, tf in sparse.items()}


async def search(
    profile_id: str | uuid.UUID,
    tenant_id: str,
    kb_ids: list[str],
    mode: str,
    query_vector: list[float] | None,
    query_sparse: dict[int, float] | None,
    top_k: int,
    hybrid_alpha: float = 0.5,
    score_threshold: float = 0.0,
    document_ids: list[str] | None = None,
) -> list[tuple[str, float, dict[str, Any]]]:
    """Unified search entrypoint. Returns (chunk_id, score, payload) tuples."""
    if mode == "sparse":
        hits = await _search_sparse(profile_id, tenant_id, kb_ids, query_sparse or {}, top_k, document_ids)
    elif mode == "hybrid" and query_sparse and query_vector:
        hits = await hybrid_search(
            profile_id, tenant_id, kb_ids, query_vector, query_sparse, top_k, hybrid_alpha, score_threshold, document_ids
        )
    elif query_vector is not None:
        hits = await _search_dense(profile_id, tenant_id, kb_ids, query_vector, top_k, score_threshold, document_ids)
    else:
        hits = await _search_sparse(profile_id, tenant_id, kb_ids, query_sparse or {}, top_k, document_ids)

    if score_threshold > 0 and mode != "dense":
        # RRF scores are rank-based; the threshold applies to rerank/dense stages.
        pass
    return hits


def payload_to_chunk(chunk_id: str, score: float, payload: dict[str, Any]) -> RetrievedChunk:
    return RetrievedChunk(
        chunk_id=chunk_id,
        document_id=str(payload.get("document_id", "")),
        knowledge_base_id=str(payload.get("knowledge_base_id", "")),
        document_filename=str(payload.get("document_filename", "")),
        page_number=payload.get("page_number"),
        heading=payload.get("heading"),
        content=str(payload.get("content", "")),
        score=score,
        metadata=payload,
    )
