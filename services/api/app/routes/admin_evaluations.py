"""Admin evaluation routes: launch RAG-pipeline evaluation runs, inspect history.

Platform-admin only. Runs execute in the background; clients poll the run
detail endpoint until status is completed/failed.
"""

from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy import select

from nexus_core.db import models
from nexus_core.schemas.common import RetrievalConfig

from app.deps import ApiError, PrincipalDep, SessionDep

router = APIRouter(prefix="/admin/evaluations", tags=["admin-evaluations"])


class JudgeConfig(BaseModel):
    base_url: str
    model: str
    api_key: str | None = None


class CreateEvalRunRequest(BaseModel):
    kb_id: str
    num_questions: int = Field(default=6, ge=2, le=12)
    settings: RetrievalConfig = Field(default_factory=RetrievalConfig)
    include_generation: bool = True
    judge: JudgeConfig | None = None


def _is_evaluation_admin(principal, tenant_id) -> bool:
    """Platform admins evaluate anything; org admins evaluate their own org's collections."""
    if principal.is_platform_admin:
        return True
    from nexus_core.db.models import Role

    return principal.memberships.get(tenant_id) == Role.ORG_ADMIN


@router.post("/runs", status_code=202)
async def create_run(body: CreateEvalRunRequest, principal: PrincipalDep, session: SessionDep) -> dict:
    kb = await session.get(models.KnowledgeBase, uuid.UUID(body.kb_id))
    if kb is None:
        raise ApiError(404, "not_found", "Knowledge base not found")
    if not _is_evaluation_admin(principal, kb.tenant_id):
        raise ApiError(403, "forbidden", "Only platform admins or the collection's org admin can run evaluations")

    dataset = models.EvaluationDataset(
        name=f"auto:{kb.name}:{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}",
        description=f"Auto-generated evaluation for '{kb.name}' ({body.num_questions} questions)",
        questions=[{"placeholder": i} for i in range(body.num_questions)],  # filled by the engine
        created_by=principal.user_id,
    )
    session.add(dataset)
    await session.flush()

    run = models.EvaluationRun(
        dataset_id=dataset.id,
        knowledge_base_ids=[body.kb_id],
        mode=body.settings.mode,
        top_k=body.settings.top_k,
        status="running",
        results={
            "settings": {
                "retrieval": body.settings.model_dump(mode="json"),
                "include_generation": body.include_generation,
                "judge": body.judge.model_dump() if body.judge else None,
            }
        },
        created_by=principal.user_id,
    )
    session.add(run)
    await session.commit()

    from app.services.evaluation_engine import execute_evaluation_run

    asyncio.create_task(execute_evaluation_run(run.id))
    return {"run_id": str(run.id), "dataset_id": str(dataset.id), "status": "running"}


@router.get("/runs")
async def list_runs(principal: PrincipalDep, session: SessionDep, limit: int = 50) -> list[dict]:
    runs = (await session.scalars(
        select(models.EvaluationRun).order_by(models.EvaluationRun.created_at.desc()).limit(min(limit, 200)))).all()
    out = []
    for run in runs:
        # scope: platform admin sees all; org admins see runs on their tenants' KBs
        kb_tenant = None
        if run.knowledge_base_ids:
            kb = await session.get(models.KnowledgeBase, uuid.UUID(run.knowledge_base_ids[0]))
            kb_tenant = kb.tenant_id if kb else None
        if not principal.is_platform_admin and (kb_tenant is None or kb_tenant not in principal.memberships
                or principal.memberships.get(kb_tenant) != "org_admin"):
            continue
        dataset = await session.get(models.EvaluationDataset, run.dataset_id)
        creator = await session.get(models.User, run.created_by) if run.created_by else None
        results = run.results or {}
        retrieval = results.get("retrieval", {})
        out.append({
            "id": str(run.id),
            "dataset_name": dataset.name if dataset else "",
            "kb_ids": run.knowledge_base_ids,
            "mode": run.mode,
            "top_k": run.top_k,
            "status": run.status,
            "question_count": results.get("question_count"),
            "recall_at_k": retrieval.get("recall_at_k"),
            "mrr": retrieval.get("mrr"),
            "ndcg_at_k": retrieval.get("ndcg_at_k"),
            "created_by": creator.email if creator else None,
            "created_at": run.created_at.isoformat(),
        })
    return out


@router.get("/runs/{run_id}")
async def get_run(run_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> dict:
    run = await session.get(models.EvaluationRun, run_id)
    if run is None:
        raise ApiError(404, "not_found", "Run not found")
    kb_tenant = None
    if run.knowledge_base_ids:
        kb = await session.get(models.KnowledgeBase, uuid.UUID(run.knowledge_base_ids[0]))
        kb_tenant = kb.tenant_id if kb else None
    if not principal.is_platform_admin:
        from nexus_core.db.models import Role

        if kb_tenant is None or principal.memberships.get(kb_tenant) != Role.ORG_ADMIN:
            raise ApiError(403, "forbidden", "Only platform admins or the collection's org admin can view this run")
    dataset = await session.get(models.EvaluationDataset, run.dataset_id)
    creator = await session.get(models.User, run.created_by) if run.created_by else None
    return {
        "id": str(run.id),
        "dataset_name": dataset.name if dataset else "",
        "status": run.status,
        "mode": run.mode,
        "top_k": run.top_k,
        "results": run.results or {},
        "created_by": creator.email if creator else None,
        "created_at": run.created_at.isoformat(),
    }
