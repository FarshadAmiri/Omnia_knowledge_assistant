"""Executions: create (202 + queue), inspect, cancel, events replay, sources."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, select

from nexus_core.clients.rabbitmq import RK_AGENT, publish_job
from nexus_core.db import models
from nexus_core.db.models import ExecutionStatus, Permission
from nexus_core.schemas.common import ConversationConfig
from nexus_core.security import AuthorizationService
from nexus_core.services.audit import audit

from app.deps import ApiError, PaginationDep, PrincipalDep, SessionDep
from app.serializers import event_dto, execution_dto

router = APIRouter(prefix="/executions", tags=["executions"])


class CreateExecutionRequest(BaseModel):
    conversation_id: str
    content: str = Field(min_length=1, max_length=32000)


async def _owned_execution(session, principal, execution_id: uuid.UUID) -> models.Execution:
    execution = await session.get(models.Execution, execution_id)
    if execution is None:
        raise ApiError(404, "not_found", "Execution not found")
    conversation = await session.get(models.Conversation, execution.conversation_id)
    if conversation is None:
        raise ApiError(404, "not_found", "Conversation not found")
    if conversation.user_id != principal.user_id and not principal.is_platform_admin:
        raise ApiError(403, "forbidden", "Not your execution")
    return execution


@router.post("", status_code=202)
async def create_execution(body: CreateExecutionRequest, principal: PrincipalDep, session: SessionDep) -> dict:
    conversation = await session.get(models.Conversation, uuid.UUID(body.conversation_id))
    if conversation is None:
        raise ApiError(404, "not_found", "Conversation not found")
    if conversation.user_id != principal.user_id and not principal.is_platform_admin:
        raise ApiError(403, "forbidden", "Not your conversation")

    # Resolve + validate configuration at creation time; snapshot freezes it.
    config_row = (
        await session.scalars(
            select(models.ConversationConfiguration)
            .where(models.ConversationConfiguration.conversation_id == conversation.id)
            .order_by(models.ConversationConfiguration.version.desc())
            .limit(1)
        )
    ).first()
    config = ConversationConfig(**(config_row.configuration if config_row else {}))

    # Clamp KB list to authorized KBs *at submission time* (server-side decision,
    # never trusted from any client). Pinned documents must belong to authorized KBs.
    authz = AuthorizationService(session)
    if config.retrieval.knowledge_base_ids:
        granted = await authz.authorized_knowledge_bases(principal, conversation.tenant_id, Permission.READ)
        config.retrieval.knowledge_base_ids = [
            kb for kb in config.retrieval.knowledge_base_ids if kb in granted
        ]
    if config.retrieval.document_ids:
        allowed_docs = set(
            await session.scalars(
                select(models.Document.id).where(
                    models.Document.id.in_(config.retrieval.document_ids),
                    models.Document.knowledge_base_id.in_(config.retrieval.knowledge_base_ids or [uuid.uuid4()]),
                )
            )
        )
        config.retrieval.document_ids = [d for d in config.retrieval.document_ids if d in allowed_docs]

    user_message = models.Message(
        conversation_id=conversation.id, role="user", content=body.content, status="completed")
    session.add(user_message)
    await session.flush()

    execution = models.Execution(
        conversation_id=conversation.id,
        user_message_id=user_message.id,
        status=ExecutionStatus.QUEUED,
        configuration_snapshot=config.model_dump(mode="json"),
    )
    session.add(execution)
    await session.commit()

    await audit(session, "execution.created", tenant_id=conversation.tenant_id, actor_id=principal.user_id,
                actor_email=principal.email, resource_type="execution", resource_id=execution.id)

    try:
        await publish_job(RK_AGENT, {
            "execution_id": str(execution.id),
            "conversation_id": str(conversation.id),
            "user_message_id": str(user_message.id),
        })
    except Exception as exc:
        execution.status = ExecutionStatus.FAILED
        execution.error_message = "Queue unavailable"
        await session.commit()
        raise ApiError(503, "service_unavailable", "Execution queue unavailable") from exc

    return {
        "execution_id": str(execution.id),
        "user_message_id": str(user_message.id),
        "conversation_id": str(conversation.id),
    }


@router.get("")
async def list_executions(pagination: PaginationDep, principal: PrincipalDep, session: SessionDep,
                          conversation_id: str | None = None, status: str | None = None) -> dict:
    query = (
        select(models.Execution)
        .join(models.Conversation, models.Conversation.id == models.Execution.conversation_id)
        .where(models.Conversation.user_id == principal.user_id)
        .order_by(models.Execution.created_at.desc())
    )
    count_query = (
        select(func.count())
        .select_from(models.Execution)
        .join(models.Conversation, models.Conversation.id == models.Execution.conversation_id)
        .where(models.Conversation.user_id == principal.user_id)
    )
    if conversation_id:
        query = query.where(models.Execution.conversation_id == uuid.UUID(conversation_id))
        count_query = count_query.where(models.Execution.conversation_id == uuid.UUID(conversation_id))
    if status:
        query = query.where(models.Execution.status == status)
        count_query = count_query.where(models.Execution.status == status)
    total = await session.scalar(count_query)
    executions = (await session.scalars(query.offset(pagination.offset).limit(pagination.page_size))).all()
    return {"items": [execution_dto(e) for e in executions], "total": total,
            "page": pagination.page, "page_size": pagination.page_size}


@router.get("/{execution_id}")
async def get_execution(execution_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> dict:
    execution = await _owned_execution(session, principal, execution_id)
    return execution_dto(execution)


@router.post("/{execution_id}/cancel")
async def cancel_execution(execution_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> dict:
    execution = await _owned_execution(session, principal, execution_id)
    if execution.status in (ExecutionStatus.QUEUED, ExecutionStatus.RUNNING):
        execution.status = ExecutionStatus.CANCELLED
        execution.completed_at = execution.completed_at or datetime.now(UTC)
        await session.commit()
        try:
            from nexus_core.clients.redis_client import ExecutionEventStream, get_redis

            await ExecutionEventStream(get_redis()).signal_cancel(str(execution.id))
        except Exception:
            pass
        await audit(session, "execution.cancelled", actor_id=principal.user_id, actor_email=principal.email,
                    resource_type="execution", resource_id=execution_id)
    return execution_dto(execution)


@router.get("/{execution_id}/events")
async def list_events(execution_id: uuid.UUID, principal: PrincipalDep, session: SessionDep,
                      after_seq: int = 0) -> dict:
    execution = await _owned_execution(session, principal, execution_id)
    events = (await session.scalars(
        select(models.ExecutionEvent)
        .where(models.ExecutionEvent.execution_id == execution.id,
               models.ExecutionEvent.sequence_number > after_seq)
        .order_by(models.ExecutionEvent.sequence_number))).all()
    last_seq = events[-1].sequence_number if events else after_seq
    return {"items": [event_dto(e) for e in events], "last_seq": last_seq}


@router.get("/{execution_id}/sources")
async def list_sources(execution_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> list[dict]:
    execution = await _owned_execution(session, principal, execution_id)
    sources = (await session.scalars(
        select(models.ExecutionSource).where(models.ExecutionSource.execution_id == execution.id))).all()
    result = []
    for source in sources:
        chunk = await session.get(models.DocumentChunk, source.chunk_id)
        document = await session.get(models.Document, source.document_id)
        result.append({
            "document_id": str(source.document_id),
            "chunk_id": str(source.chunk_id),
            "document_filename": document.filename if document else "",
            "page_number": chunk.page_number if chunk else None,
            "excerpt": (chunk.content[:400] if chunk else ""),
            "retrieval_score": source.retrieval_score,
            "rerank_score": source.rerank_score,
            "source_metadata": source.source_metadata or {},
        })
    return result


class ClarifyRequest(BaseModel):
    answer: str = Field(default="", max_length=2000)
    stop_asking: bool = False

    @model_validator(mode="after")
    def check(self) -> "ClarifyRequest":
        if not self.stop_asking and not self.answer.strip():
            raise ValueError("answer is required unless stop_asking is true")
        return self


@router.post("/{execution_id}/clarify")
async def clarify_execution(execution_id: uuid.UUID, body: ClarifyRequest,
                            principal: PrincipalDep, session: SessionDep) -> dict:
    """Answer an orchestrator clarification question (human-in-the-loop).

    Only valid while the execution is `waiting_input`. Appends the Q/A pair to
    the persisted agent state and re-queues the execution.
    """
    execution = await _owned_execution(session, principal, execution_id)
    if execution.status != ExecutionStatus.WAITING_INPUT:
        raise ApiError(409, "conflict", f"Execution is not waiting for input (status: {execution.status})")

    # IMPORTANT: deep-copy before mutating — in-place edits of a JSONB column's
    # loaded dict are invisible to SQLAlchemy's change detection (the committed
    # state references the same object) and the answer would silently never persist.
    import copy

    agent_state = copy.deepcopy(execution.agent_state) if execution.agent_state else {}
    pending = agent_state.get("pending") or {}
    clarifications = list(agent_state.get("clarifications", []))
    clarifications.append({
        "question": pending.get("question", ""),
        "answer": body.answer.strip(),
        "answered_at": datetime.now(UTC).isoformat(),
    })
    agent_state.update({
        "clarifications": clarifications,
        "stop_asking": bool(body.stop_asking) or bool(agent_state.get("stop_asking")),
        "pending": None,
    })
    execution.agent_state = agent_state
    execution.status = ExecutionStatus.QUEUED
    await session.commit()

    await audit(session, "execution.clarified", actor_id=principal.user_id, actor_email=principal.email,
                resource_type="execution", resource_id=execution_id,
                metadata={"stop_asking": bool(body.stop_asking)})
    try:
        await publish_job(RK_AGENT, {
            "execution_id": str(execution.id),
            "conversation_id": str(execution.conversation_id),
            "user_message_id": str(execution.user_message_id),
        })
    except Exception as exc:
        execution.status = ExecutionStatus.FAILED
        execution.error_message = "Queue unavailable"
        await session.commit()
        raise ApiError(503, "service_unavailable", "Execution queue unavailable") from exc

    return execution_dto(execution)


@router.get("/{execution_id}/trace")
async def get_execution_trace(execution_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> dict:
    """Structured, UI-ready execution trace: workflow decision, every stage
    (classification, plan, retrieval legs, tools, crew, cache, clarifications,
    evidence evaluation, validation), evidence with scores, and raw timeline."""
    execution = await _owned_execution(session, principal, execution_id)
    events = (await session.scalars(
        select(models.ExecutionEvent)
        .where(models.ExecutionEvent.execution_id == execution.id)
        .order_by(models.ExecutionEvent.sequence_number))).all()

    classification = None
    plan = None
    stages: list[dict] = []
    validation = None
    cache_event = None
    clarifications: list[dict] = []
    usage = None
    started_at = None
    finished_at = None
    total_retrieval_ms = 0
    tool_ms = 0

    for event in events:
        etype, data = event.event_type, event.payload or {}
        if started_at is None and etype not in ("execution.status",):
            started_at = event.created_at
        finished_at = event.created_at
        if etype == "query.classified":
            classification = data
        elif etype == "plan.created":
            plan = data.get("steps", [])
        elif etype == "retrieval.started":
            stages.append({"type": "retrieval", "stage_id": data.get("stage_id"), "query": data.get("query"),
                           "kb_ids": data.get("kb_ids", []), "mode": data.get("mode"),
                           "query_expansion": data.get("query_expansion", False),
                           "rag_fusion": data.get("rag_fusion", False),
                           "pinned_document_ids": data.get("pinned_document_ids", [])})
        elif etype == "retrieval.completed":
            total_retrieval_ms += int(data.get("duration_ms") or 0)
            for stage in reversed(stages):
                if stage["type"] == "retrieval" and stage.get("stage_id") == data.get("stage_id") and "sources_count" not in stage:
                    stage.update({"sources_count": data.get("sources_count"), "duration_ms": data.get("duration_ms"),
                                  "reranked": data.get("reranked"), "fused": data.get("fused"),
                                  "queries_used": data.get("queries_used", [])})
                    break
        elif etype == "tool.started":
            stages.append({"type": "tool", "tool_call_id": data.get("tool_call_id"), "tool": data.get("tool"),
                           "arguments": data.get("arguments", {})})
        elif etype == "tool.completed":
            tool_ms += int(data.get("duration_ms") or 0)
            for stage in reversed(stages):
                if stage["type"] == "tool" and stage.get("tool_call_id") == data.get("tool_call_id") and "ok" not in stage:
                    stage.update({"ok": data.get("ok"), "duration_ms": data.get("duration_ms"),
                                  "summary": data.get("summary")})
                    break
        elif etype == "crew.started":
            stages.append({"type": "crew", "agents": data.get("agents", []), "events": []})
        elif etype in ("crew.progress", "crew.completed"):
            for stage in reversed(stages):
                if stage["type"] == "crew":
                    stage["events"].append({"type": etype, "data": data})
                    break
        elif etype == "evidence.evaluated":
            stages.append({"type": "evidence_evaluation", "sufficient": data.get("sufficient"),
                           "reasoning": data.get("reasoning"), "gaps": data.get("gaps", []),
                           "iteration": data.get("iteration")})
        elif etype == "cache.checked":
            cache_event = data
            stages.append({"type": "cache", **data})
        elif etype == "clarification.requested":
            stages.append({"type": "clarification", "direction": "requested", **data})
            clarifications.append({"question": data.get("question"), "status": "requested"})
        elif etype == "clarification.answered":
            stages.append({"type": "clarification", "direction": "answered", **data})
            if clarifications:
                clarifications[-1].update({"answer": data.get("last_answer"), "status": "answered"})
        elif etype == "clarification.skipped":
            stages.append({"type": "clarification", "direction": "skipped", **data})
        elif etype == "validation.completed":
            validation = data
        elif etype == "usage.updated":
            usage = data

    sources = []
    source_rows = (await session.scalars(
        select(models.ExecutionSource).where(models.ExecutionSource.execution_id == execution.id))).all()
    for source in source_rows:
        chunk = await session.get(models.DocumentChunk, source.chunk_id)
        document = await session.get(models.Document, source.document_id)
        sources.append({
            "document_filename": document.filename if document else "",
            "page_number": chunk.page_number if chunk else None,
            "excerpt": (chunk.content[:400] if chunk else ""),
            "retrieval_score": source.retrieval_score,
            "rerank_score": source.rerank_score,
        })

    return {
        "execution": {
            "id": str(execution.id), "status": execution.status,
            "error_message": execution.error_message,
            "token_usage": execution.token_usage,
            "started_at": execution.started_at.isoformat() if execution.started_at else None,
            "completed_at": execution.completed_at.isoformat() if execution.completed_at else None,
        },
        "configuration": execution.configuration_snapshot or {},
        "agent_state": {k: v for k, v in (execution.agent_state or {}).items() if k != "pending"},
        "classification": classification,
        "plan": plan,
        "stages": stages,
        "evidence": sources,
        "validation": validation,
        "cache": cache_event,
        "clarifications": clarifications,
        "timings": {
            "retrieval_ms": total_retrieval_ms,
            "tools_ms": tool_ms,
            "events_count": len(events),
        },
        "usage": usage or execution.token_usage,
        "timeline": [
            {"seq": e.sequence_number, "type": e.event_type, "ts": e.created_at.isoformat(),
             "data": e.payload or {}}
            for e in events
        ],
    }
