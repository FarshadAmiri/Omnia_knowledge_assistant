"""Retrieval playground endpoint — uses the same engine as the agent, with full authz."""

from __future__ import annotations

import uuid

from fastapi import APIRouter
from pydantic import BaseModel, Field

from nexus_core.db import models
from nexus_core.db.models import Permission
from nexus_core.retrieval.engine import RetrievalRequest, RetrievalService
from nexus_core.security import AuthorizationService

from app.deps import ApiError, PrincipalDep, SessionDep

router = APIRouter(prefix="/search", tags=["search"])


class SearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=2000)
    knowledge_base_ids: list[str]
    mode: str = "hybrid"
    top_k: int = Field(default=10, ge=1, le=50)
    similarity_threshold: float = Field(default=0.0, ge=0.0, le=1.0)
    hybrid_alpha: float = Field(default=0.5, ge=0.0, le=1.0)
    reranking_enabled: bool = False
    final_top_k: int = Field(default=5, ge=1, le=20)


@router.post("")
async def search(body: SearchRequest, principal: PrincipalDep, session: SessionDep) -> dict:
    kb_ids = [uuid.UUID(k) for k in body.knowledge_base_ids]
    if not kb_ids:
        raise ApiError(422, "validation_error", "knowledge_base_ids required")

    # Authorization: only KBs the principal can read are searched.
    authz = AuthorizationService(session)
    allowed: set[uuid.UUID] = set()
    requested: dict[uuid.UUID, models.KnowledgeBase] = {}
    for kb_id in kb_ids:
        kb = await session.get(models.KnowledgeBase, kb_id)
        if kb is None:
            raise ApiError(404, "not_found", f"Knowledge base {kb_id} not found")
        requested[kb_id] = kb
    for tenant_id in {kb.tenant_id for kb in requested.values()}:
        granted = await authz.authorized_knowledge_bases(principal, tenant_id, Permission.READ)
        allowed.update(granted.keys())
    denied = [str(k) for k in kb_ids if k not in allowed]
    if denied:
        raise ApiError(403, "forbidden", f"No access to knowledge bases: {denied}")

    service = RetrievalService(session)
    result = await service.retrieve(RetrievalRequest(
        query=body.query,
        knowledge_base_ids=[k for k in kb_ids if k in allowed],
        mode=body.mode,
        top_k=body.top_k,
        similarity_threshold=body.similarity_threshold,
        hybrid_alpha=body.hybrid_alpha,
        reranking_enabled=body.reranking_enabled,
        final_top_k=body.final_top_k or body.top_k,
    ))
    return {
        "results": [c.model_dump() for c in result.chunks],
        "mode_used": result.mode_used,
        "reranked": result.reranked,
        "duration_ms": result.duration_ms,
        "candidates": result.candidates,
    }
