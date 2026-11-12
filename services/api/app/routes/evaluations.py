"""Evaluations: datasets + runs (deterministic retrieval metrics)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import select

from nexus_core.db import models
from nexus_core.db.models import Permission
from nexus_core.evaluation.metrics import mrr, ndcg, precision_at_k, recall_at_k
from nexus_core.retrieval.engine import RetrievalRequest, RetrievalService
from nexus_core.security import AuthorizationService

from app.deps import ApiError, PrincipalDep, SessionDep

router = APIRouter(prefix="/evaluations", tags=["evaluations"])


class CreateRunRequest(BaseModel):
    dataset_id: str
    knowledge_base_ids: list[str]
    mode: str = "hybrid"
    top_k: int = 10


@router.get("/datasets")
async def list_datasets(principal: PrincipalDep, session: SessionDep) -> list[dict]:
    datasets = (await session.scalars(select(models.EvaluationDataset))).all()
    return [{
        "id": str(d.id), "name": d.name, "description": d.description,
        "question_count": len(d.questions or []),
    } for d in datasets]


@router.post("/runs", status_code=201)
async def create_run(body: CreateRunRequest, principal: PrincipalDep, session: SessionDep) -> dict:
    dataset = await session.get(models.EvaluationDataset, uuid.UUID(body.dataset_id))
    if dataset is None:
        raise ApiError(404, "not_found", "Dataset not found")

    kb_ids = [uuid.UUID(k) for k in body.knowledge_base_ids]
    authz = AuthorizationService(session)
    for tenant_id in principal.memberships:
        granted = await authz.authorized_knowledge_bases(principal, tenant_id, Permission.READ)
        kb_ids = [k for k in kb_ids if k in granted]
    if not kb_ids:
        raise ApiError(422, "validation_error", "No accessible knowledge bases selected")

    service = RetrievalService(session)
    per_question = []
    recalls, precisions, mrrs, ndcgs = [], [], [], []
    k = body.top_k

    for question in dataset.questions or []:
        result = await service.retrieve(RetrievalRequest(
            query=question["question"], knowledge_base_ids=kb_ids, mode=body.mode,
            top_k=k, final_top_k=k))
        expected_doc = question.get("expected_doc", "")
        keywords = [kw.lower() for kw in question.get("keywords", [])]
        ranked_docs = [c.document_filename for c in result.chunks]
        relevance = [1.0 if doc == expected_doc else (0.5 if any(kw in c.content.lower() for kw in keywords) else 0.0)
                     for doc, c in zip(ranked_docs, result.chunks, strict=False)]

        r = recall_at_k(relevance, k, min_relevance=1.0)
        p = precision_at_k(relevance, k, min_relevance=0.5)
        m = mrr(relevance, min_relevance=1.0)
        n = ndcg(relevance, k)
        recalls.append(r); precisions.append(p); mrrs.append(m); ndcgs.append(n)
        per_question.append({
            "question": question["question"], "expected_doc": expected_doc,
            "hit": r > 0, "recall": r, "precision": p, "mrr": m, "ndcg": n,
            "retrieved": [{"filename": f, "score": round(c.score, 4)} for f, c in list(zip(ranked_docs, result.chunks, strict=False))[:5]],
        })

    n = max(1, len(per_question))
    run = models.EvaluationRun(
        dataset_id=dataset.id, knowledge_base_ids=[str(k) for k in kb_ids],
        mode=body.mode, top_k=k, status="completed",
        results={
            "recall_at_k": round(sum(recalls) / n, 4),
            "precision_at_k": round(sum(precisions) / n, 4),
            "mrr": round(sum(mrrs) / n, 4),
            "ndcg": round(sum(ndcgs) / n, 4),
            "per_question": per_question,
        },
        created_by=principal.user_id,
    )
    session.add(run)
    await session.commit()
    return {"id": str(run.id), "status": run.status, "mode": run.mode, "top_k": run.top_k, "results": run.results}
