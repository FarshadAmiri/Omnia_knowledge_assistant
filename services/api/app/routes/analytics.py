"""Analytics: usage overview and time series (tenant-scoped)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter
from sqlalchemy import func, select

from nexus_core.db import models

from app.deps import PrincipalDep, SessionDep

router = APIRouter(prefix="/analytics", tags=["analytics"])


@router.get("/overview")
async def overview(principal: PrincipalDep, session: SessionDep) -> dict:
    tenants = list(principal.memberships)
    if principal.is_platform_admin and not tenants:
        tenants_rows = (await session.scalars(select(models.Organization.id))).all()
        tenants = list(tenants_rows)

    kb_count = await session.scalar(
        select(func.count()).where(models.KnowledgeBase.tenant_id.in_(tenants or [uuid.uuid4()])))
    doc_count = await session.scalar(
        select(func.count()).where(models.Document.tenant_id.in_(tenants or [uuid.uuid4()])))
    conv_count = await session.scalar(
        select(func.count()).where(models.Conversation.tenant_id.in_(tenants or [uuid.uuid4()])))

    execution_rows = (
        await session.execute(
            select(models.Execution.status, func.count())
            .join(models.Conversation, models.Conversation.id == models.Execution.conversation_id)
            .where(models.Conversation.tenant_id.in_(tenants or [uuid.uuid4()]))
            .group_by(models.Execution.status)
        )
    ).all()
    executions_by_status = {status: count for status, count in execution_rows}
    total_executions = sum(executions_by_status.values())

    since = datetime.now(UTC) - timedelta(days=30)
    token_rows = (
        await session.execute(
            select(func.coalesce(func.sum(models.UsageRecord.prompt_tokens), 0),
                   func.coalesce(func.sum(models.UsageRecord.completion_tokens), 0))
            .where(models.UsageRecord.tenant_id.in_(tenants or [uuid.uuid4()]),
                   models.UsageRecord.date >= since)
        )
    ).first()
    tokens_30d = int(token_rows[0] + token_rows[1]) if token_rows else 0

    daily = (
        await session.execute(
            select(func.date_trunc("day", models.UsageRecord.date).label("day"),
                   func.count(func.distinct(models.UsageRecord.execution_id)),
                   func.coalesce(func.sum(models.UsageRecord.prompt_tokens + models.UsageRecord.completion_tokens), 0))
            .where(models.UsageRecord.tenant_id.in_(tenants or [uuid.uuid4()]),
                   models.UsageRecord.date >= since)
            .group_by("day").order_by("day")
        )
    ).all()
    daily_usage = [{"date": day.date().isoformat(), "executions": int(n), "tokens": int(t)} for day, n, t in daily]

    return {
        "documents": doc_count,
        "knowledge_bases": kb_count,
        "conversations": conv_count,
        "executions": total_executions,
        "total_tokens_30d": tokens_30d,
        "executions_by_status": executions_by_status,
        "daily_usage": daily_usage,
        "top_knowledge_bases": [],
    }


@router.get("/usage")
async def usage(principal: PrincipalDep, session: SessionDep, days: int = 30) -> list[dict]:
    tenants = list(principal.memberships)
    since = datetime.now(UTC) - timedelta(days=min(days, 365))
    rows = (
        await session.execute(
            select(func.date_trunc("day", models.UsageRecord.date).label("day"),
                   func.count(func.distinct(models.UsageRecord.execution_id)),
                   func.coalesce(func.sum(models.UsageRecord.prompt_tokens + models.UsageRecord.completion_tokens), 0))
            .where(models.UsageRecord.tenant_id.in_(tenants or [uuid.uuid4()]),
                   models.UsageRecord.date >= since)
            .group_by("day").order_by("day")
        )
    ).all()
    return [{"date": day.date().isoformat(), "executions": int(n), "tokens": int(t)} for day, n, t in rows]
