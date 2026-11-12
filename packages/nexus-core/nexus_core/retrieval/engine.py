"""Unified retrieval engine.

Contract: the CALLER is responsible for authorization — it must pass only
knowledge-base ids that the principal is entitled to (resolved in PostgreSQL).
The engine enforces tenant scoping in every Qdrant filter as defense-in-depth.

Pipeline (single query):
    embed → dense/sparse/hybrid (weighted RRF) → dedupe → optional rerank → threshold → final

Pipeline (RAG fusion, ``query_expansion``):
    LLM sub-queries → search per query → **cross-query RRF fusion** → dedupe →
    optional rerank → threshold → final. Every variant's hits compete in one
    fused ranking, so evidence found by any phrasing surfaces.
"""

from __future__ import annotations

import asyncio
import time
import uuid
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus_core.clients import embeddings_client as embeddings
from nexus_core.clients import qdrant_client as qd
from nexus_core.clients import reranker_client
from nexus_core.db import models
from nexus_core.logging import get_logger
from nexus_core.retrieval.expansion import expand_query
from nexus_core.schemas.common import RetrievedChunk

log = get_logger(__name__)

_FUSION_K = 60
_FUSION_MAX_QUERIES = 4


@dataclass
class RetrievalRequest:
    query: str
    knowledge_base_ids: list[uuid.UUID]
    mode: str = "hybrid"  # dense|sparse|hybrid
    top_k: int = 10
    similarity_threshold: float = 0.0
    hybrid_alpha: float = 0.5
    reranking_enabled: bool = False
    final_top_k: int = 5
    document_ids: list[str] | None = None
    query_expansion: bool = False
    expanded_queries: list[str] | None = None


@dataclass
class RetrievalResult:
    chunks: list[RetrievedChunk] = field(default_factory=list)
    mode_used: str = "hybrid"
    reranked: bool = False
    duration_ms: int = 0
    candidates: int = 0
    queries_used: list[str] = field(default_factory=list)
    fused: bool = False


class RetrievalService:
    def __init__(self, session: AsyncSession):
        self.session = session

    async def _resolve_profiles(self, kb_ids: list[uuid.UUID]) -> dict[uuid.UUID, models.EmbeddingProfile | None]:
        """Group KBs by embedding profile. Falls back to the platform default profile."""
        kbs = (
            await self.session.scalars(
                select(models.KnowledgeBase).where(models.KnowledgeBase.id.in_(kb_ids or [uuid.uuid4()]))
            )
        ).all()
        default_profile = (
            await self.session.scalars(
                select(models.EmbeddingProfile).where(models.EmbeddingProfile.is_default.is_(True))
            )
        ).first()
        profiles: dict[uuid.UUID, models.EmbeddingProfile | None] = {}
        for kb in kbs:
            profile = None
            if kb.embedding_profile_id:
                profile = await self.session.get(models.EmbeddingProfile, kb.embedding_profile_id)
            profiles[kb.id] = profile or default_profile
        return profiles

    # ------------------------------------------------------------------ public
    async def retrieve(self, request: RetrievalRequest) -> RetrievalResult:
        started = time.perf_counter()
        kb_ids = request.knowledge_base_ids
        if not kb_ids:
            return RetrievalResult(mode_used=request.mode, duration_ms=0, queries_used=[request.query])

        if request.expanded_queries:
            queries = request.expanded_queries[:_FUSION_MAX_QUERIES]
        else:
            queries = [request.query]
            if request.query_expansion:
                queries = (await expand_query(request.query))[:_FUSION_MAX_QUERIES]

        if len(queries) > 1:
            result = await self._retrieve_fused(queries, request)
        else:
            result = await self._retrieve_single(request)
        result.queries_used = queries
        result.fused = len(queries) > 1
        result.duration_ms = int((time.perf_counter() - started) * 1000)
        return result

    # ---------------------------------------------------------------- internals
    async def _load_scope(self, kb_ids: list[uuid.UUID]) -> tuple[str, dict[str, list[uuid.UUID]], dict]:
        """Returns (tenant_id, collection→kb_ids groups, kb→profile map)."""
        kbs = (
            await self.session.scalars(select(models.KnowledgeBase).where(models.KnowledgeBase.id.in_(kb_ids)))
        ).all()
        if not kbs:
            return "", {}, {}
        tenant_id = str(kbs[0].tenant_id)
        profiles = await self._resolve_profiles(kb_ids)
        groups: dict[str, list[uuid.UUID]] = {}
        for kb_id in kb_ids:
            profile = profiles.get(kb_id)
            profile_key = str(profile.id) if profile else "default"
            groups.setdefault(profile_key, []).append(kb_id)
        return tenant_id, groups, profiles

    async def _search_one_query(
        self,
        tenant_id: str,
        groups: dict[str, list[uuid.UUID]],
        profiles: dict,
        request: RetrievalRequest,
        query: str,
        query_vector: list[float] | None,
        query_sparse: dict[int, float] | None,
    ) -> list[tuple[str, float, dict]]:
        hits: list[tuple[str, float, dict]] = []
        mode = request.mode
        for profile_key, group_kb_ids in groups.items():
            profile = profiles.get(group_kb_ids[0])
            profile_id = profile.id if profile else "default"
            hits.extend(await qd.search(
                profile_id=profile_id,
                tenant_id=tenant_id,
                kb_ids=[str(k) for k in group_kb_ids],
                mode=mode,
                query_vector=query_vector,
                query_sparse=query_sparse,
                top_k=request.top_k,
                hybrid_alpha=request.hybrid_alpha,
                score_threshold=request.similarity_threshold,
                document_ids=request.document_ids,
            ))
        return hits

    async def _embed_and_sparsify(self, query: str, mode: str) -> tuple[list[float] | None, dict[int, float] | None, str]:
        """Returns (dense_vector|None, sparse_map|None, effective_mode)."""
        query_vector: list[float] | None = None
        needs_dense = mode in ("dense", "hybrid")
        if needs_dense:
            try:
                query_vector = await embeddings.embed_query(query)
            except Exception:
                log.exception("query embedding failed; falling back to sparse")
                if mode == "dense":
                    mode = "sparse"
        query_sparse: dict[int, float] | None = None
        if mode in ("sparse", "hybrid"):
            query_sparse = qd.build_sparse_map(query)
        return query_vector, query_sparse, mode

    async def _retrieve_single(self, request: RetrievalRequest) -> RetrievalResult:
        kb_ids = request.knowledge_base_ids
        tenant_id, groups, profiles = await self._load_scope(kb_ids)
        if not groups:
            return RetrievalResult(mode_used=request.mode, queries_used=[request.query])

        query_vector, query_sparse, mode = await self._embed_and_sparsify(request.query, request.mode)
        hits = await self._search_one_query(tenant_id, groups, profiles, request, request.query, query_vector, query_sparse)
        chunks = [qd.payload_to_chunk(cid, score, payload) for cid, score, payload in hits]
        final = await self._post_process(chunks, request, mode)
        return RetrievalResult(chunks=final, mode_used=mode, reranked=final and any(c.rerank_score is not None for c in final),
                               candidates=len(chunks))

    async def _retrieve_fused(self, queries: list[str], request: RetrievalRequest) -> RetrievalResult:
        """RAG fusion: search per query variant, fuse with cross-query RRF."""
        tenant_id, groups, profiles = await self._load_scope(request.knowledge_base_ids)
        if not groups:
            return RetrievalResult(mode_used=request.mode)

        per_query_vectors = await asyncio.gather(*[self._embed_and_sparsify(q, request.mode) for q in queries])
        search_tasks = [
            self._search_one_query(tenant_id, groups, profiles, request, query, vec, sparse)
            for query, (vec, sparse, _mode) in zip(queries, per_query_vectors, strict=True)
        ]
        results_per_query = await asyncio.gather(*search_tasks, return_exceptions=True)

        fused_scores: dict[str, float] = {}
        payloads: dict[str, dict] = {}
        for rank_lists in results_per_query:
            if isinstance(rank_lists, Exception):
                log.warning("fusion leg failed", extra={"error": str(rank_lists)})
                continue
            for rank, (chunk_id, _score, payload) in enumerate(rank_lists):
                fused_scores[chunk_id] = fused_scores.get(chunk_id, 0.0) + 1.0 / (_FUSION_K + rank + 1)
                payloads[chunk_id] = payload

        ranked = sorted(fused_scores.items(), key=lambda kv: kv[1], reverse=True)[: request.top_k]
        chunks = [qd.payload_to_chunk(cid, score, payloads[cid]) for cid, score in ranked]
        final = await self._post_process(chunks, request, request.mode)
        return RetrievalResult(chunks=final, mode_used=request.mode,
                               reranked=final and any(c.rerank_score is not None for c in final),
                               candidates=len(chunks))

    async def _post_process(self, chunks: list[RetrievedChunk], request: RetrievalRequest, mode: str) -> list[RetrievedChunk]:
        # Dedupe by (document, page, content hash)
        seen: set[tuple] = set()
        deduped: list[RetrievedChunk] = []
        for chunk in chunks:
            key = (chunk.document_id, chunk.page_number, hash(chunk.content))
            if key not in seen:
                seen.add(key)
                deduped.append(chunk)

        reranked = False
        if request.reranking_enabled and deduped:
            scores = await reranker_client.rerank(request.query, [c.content for c in deduped], top_n=len(deduped))
            if scores is not None:
                reranked = True
                for chunk, score in zip(deduped, scores, strict=False):
                    chunk.rerank_score = score
                deduped.sort(key=lambda c: (c.rerank_score or 0.0), reverse=True)

        if request.similarity_threshold > 0:
            if reranked:
                deduped = [c for c in deduped if (c.rerank_score or 0.0) >= request.similarity_threshold]
            elif mode == "dense":
                deduped = [c for c in deduped if c.score >= request.similarity_threshold]

        return deduped[: request.final_top_k or request.top_k]
