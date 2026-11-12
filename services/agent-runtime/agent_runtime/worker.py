"""Agent worker: consumes agent.execute jobs and runs the LangGraph workflow.

Per execution: fresh DB session, authorization re-resolution (the worker never
trusts the queue payload for scope), event streaming, persistence of the
assistant message + citations + sources + usage, safe cancellation.
"""

from __future__ import annotations

import asyncio
import contextlib
import uuid
from datetime import UTC, datetime

from sqlalchemy import select, update

from nexus_core.clients import minio_client
from nexus_core.clients import rabbitmq as mq
from nexus_core.clients.redis_client import ExecutionEventStream, get_redis, init_redis
from nexus_core.config import get_settings
from nexus_core.db import models
from nexus_core.db.models import ExecutionStatus, Permission
from nexus_core.db.session import get_sessionmaker, init_engine
from nexus_core.logging import get_logger, setup_logging
from nexus_core.retrieval.engine import RetrievalService
from nexus_core.security import AuthorizationService, Principal, mint_capability_token

from agent_runtime.events import EventEmitter
from agent_runtime.graph import ExecutionCancelled, RuntimeContext, build_graph
from agent_runtime.state import AgentState


log = get_logger(__name__)


def _utcnow():
    return datetime.now(UTC)


async def _resolve_authorization(session, user_id: str, tenant_id: str) -> tuple[Principal, list[str]]:
    user = await session.get(models.User, uuid.UUID(user_id))
    if user is None or not user.is_active:
        raise PermissionError("user inactive")
    memberships = (await session.scalars(
        select(models.OrganizationMember).where(models.OrganizationMember.user_id == user.id))).all()
    principal = Principal(user_id=user.id, email=user.email, is_platform_admin=user.is_platform_admin,
                          memberships={m.organization_id: m.role for m in memberships})
    tenant = uuid.UUID(tenant_id)
    if principal.is_platform_admin and tenant not in principal.memberships:
        principal.memberships[tenant] = "org_admin"
    authz = AuthorizationService(session)
    granted = await authz.authorized_knowledge_bases(principal, tenant, Permission.READ)
    return principal, [str(k) for k in granted.keys()]


async def run_execution(payload: dict) -> None:
    execution_id = payload["execution_id"]
    settings = get_settings()
    sessionmaker = get_sessionmaker()

    async with sessionmaker() as session:
        execution = await session.get(models.Execution, uuid.UUID(execution_id))
        if execution is None:
            log.error("execution not found", extra={"execution_id": execution_id})
            return
        if execution.status in (ExecutionStatus.CANCELLED, ExecutionStatus.COMPLETED):
            return
        conversation = await session.get(models.Conversation, execution.conversation_id)
        user_message = await session.get(models.Message, execution.user_message_id)

        execution.status = ExecutionStatus.RUNNING
        execution.started_at = execution.started_at or _utcnow()
        await session.commit()

        emitter = EventEmitter(session, execution_id)
        stream = ExecutionEventStream(get_redis())

        async def cancel_check() -> bool:
            try:
                return await stream.is_cancelled(execution_id)
            except Exception:
                return False

        try:
            principal, authorized_kb_ids = await _resolve_authorization(
                session, str(conversation.user_id), str(conversation.tenant_id))

            capability_token = mint_capability_token(
                principal.user_id, conversation.tenant_id, [uuid.UUID(k) for k in authorized_kb_ids])

            history_rows = (await session.scalars(
                select(models.Message).where(models.Message.conversation_id == conversation.id)
                .order_by(models.Message.created_at).limit(50))).all()
            history = [{"role": m.role, "content": m.content} for m in history_rows
                       if m.id != user_message.id and m.role in ("user", "assistant")]

            assistant_prompt = None
            if conversation.assistant_id:
                assistant = await session.get(models.Assistant, conversation.assistant_id)
                if assistant and assistant.status == "active":
                    assistant_prompt = assistant.system_prompt

            saved_state = execution.agent_state or {}
            # ---- role-aware RAG context (org role + responsibilities) ------
            membership_row = (
                await session.scalars(
                    select(models.OrganizationMember).where(
                        models.OrganizationMember.organization_id == conversation.tenant_id,
                        models.OrganizationMember.user_id == principal.user_id,
                    )
                )
            ).first()
            role_context = None
            if membership_row and (membership_row.job_title or membership_row.responsibilities):
                parts = []
                if membership_row.job_title:
                    parts.append(f"Role: {membership_row.job_title}")
                if membership_row.responsibilities:
                    parts.append(f"Responsibilities: {membership_row.responsibilities}")
                role_context = ". ".join(parts)[:500]

            state = AgentState(
                execution_id=execution_id,
                conversation_id=str(conversation.id),
                tenant_id=str(conversation.tenant_id),
                user_id=str(principal.user_id),
                authorized_kb_ids=authorized_kb_ids,
                capability_token=capability_token,
                query=user_message.content,
                history=history,
                assistant_system_prompt=assistant_prompt,
                config=execution.configuration_snapshot or {},
                clarifications=list(saved_state.get("clarifications", [])),
                stop_asking=bool(saved_state.get("stop_asking", False)),
                user_role_context=role_context,
            )

            # ---- context management (buffer + hierarchical summary + memories)
            from nexus_core.services import context_manager

            context_summary, buffered_history = await context_manager.build_context(session, conversation)
            if not conversation.incognito:
                # merge buffer with the explicit history already loaded (dedupe by message id order)
                state.context_summary = context_summary
                state.history = buffered_history
                if settings.memory_extraction_enabled:
                    state.user_memories = await context_manager.user_memories(session, principal.user_id)
            if state.clarifications:
                await emitter.emit("clarification.answered", {
                    "count": len(state.clarifications),
                    "last_answer": state.clarifications[-1].get("answer", "")[:300],
                    "stop_asking": state.stop_asking,
                })

            retrieval = RetrievalService(session)
            ctx = RuntimeContext(session, emitter, cancel_check, retrieval, capability_token)
            graph = build_graph(ctx)

            await emitter.emit("execution.started", {})
            await emitter.emit("execution.status", {"status": "running"})

            try:
                graph_result = await asyncio.wait_for(
                    graph.ainvoke(state, config={"recursion_limit": 60}),
                    timeout=settings.agent_execution_timeout_seconds)
            except asyncio.TimeoutError:
                raise TimeoutError(f"Execution timed out after {settings.agent_execution_timeout_seconds}s")

            # ainvoke returns the FINAL merged state — the input object is not mutated
            final_state = graph_result if not isinstance(graph_result, dict) else AgentState(**graph_result)

            # ---- human-in-the-loop pause -----------------------------------
            if getattr(final_state, "awaiting_input", None):
                execution.status = "waiting_input"
                execution.agent_state = {
                    "clarifications": list(final_state.clarifications or []),
                    "stop_asking": bool(final_state.stop_asking),
                    "pending": final_state.awaiting_input,
                }
                await session.commit()
                await emitter.emit("execution.waiting_input", dict(final_state.awaiting_input))
                log.info("execution paused for user input", extra={"execution_id": execution_id})
                return

            # ---- persist the assistant message & sources -------------------
            await ctx.assert_not_cancelled()
            assistant_message = models.Message(
                conversation_id=conversation.id, role="assistant",
                content=final_state.response_text, status="completed",
                token_usage=final_state.usage or None)
            session.add(assistant_message)
            await session.flush()

            for citation in final_state.citations:
                session.add(models.ExecutionSource(
                    execution_id=execution.id,
                    document_id=uuid.UUID(citation["document_id"]),
                    chunk_id=uuid.UUID(citation["chunk_id"]),
                    retrieval_score=citation.get("score", 0.0),
                    rerank_score=None,
                    source_metadata={"citation_index": citation["index"],
                                     "document_filename": citation.get("document_filename"),
                                     "page_number": citation.get("page_number")}))
            execution.token_usage = final_state.usage or None
            execution.agent_state = {"intent": final_state.intent, "complexity": final_state.complexity,
                                     "iterations": final_state.iteration,
                                     "evidence_count": len(final_state.evidence),
                                     "crew_used": bool(final_state.crew_summary),
                                     "confidence": getattr(final_state, "confidence", None)}
            execution.status = ExecutionStatus.COMPLETED
            execution.completed_at = _utcnow()
            if conversation.title in ("New conversation", ""):
                conversation.title = user_message.content[:80]
            await session.commit()

            # usage record for analytics
            if final_state.usage and (final_state.usage.get("total_tokens") or 0) > 0:
                session.add(models.UsageRecord(
                    tenant_id=conversation.tenant_id, user_id=principal.user_id, execution_id=execution.id,
                    model=settings.llm_model,
                    prompt_tokens=final_state.usage.get("prompt_tokens", 0),
                    completion_tokens=final_state.usage.get("completion_tokens", 0)))
                await session.commit()

            # ---- semantic cache store (production policy) -------------------
            # Only cache: clean RAG answers (no tool/web assistance), with enough
            # substance and valid citations when required. Web/tool answers are
            # time-sensitive and must never be served from cache.
            cfg_snapshot = execution.configuration_snapshot or {}
            cache_cfg = cfg_snapshot.get("cache", {})
            gen_cfg = cfg_snapshot.get("generation", {})
            answer_ok = (
                final_state.response_text
                and len(final_state.response_text) >= 40
                and not final_state.error
                and not final_state.tool_calls
            )
            citations_ok = (not gen_cfg.get("citation_required", True)
                            or bool(final_state.citations))
            if (cache_cfg.get("semantic_enabled") and settings.semantic_cache_enabled
                    and final_state.intent == "rag" and answer_ok and citations_ok
                    and not final_state.cache_hit):
                try:
                    from nexus_core.services.semantic_cache import SemanticCache

                    vector = await _embed_for_cache(final_state.query)
                    if vector:
                        await SemanticCache(str(conversation.tenant_id), model=settings.llm_model).store(
                            final_state.query, vector, final_state.response_text,
                            citations=final_state.citations or [])
                except Exception:
                    log.exception("semantic cache store failed")

            await emitter.emit("response.completed", {"message_id": str(assistant_message.id)})
            await emitter.emit("execution.completed", {"message_id": str(assistant_message.id)})
            await stream.trim(execution_id)

            # ---- context maintenance (low-priority queue, never blocks the answer)
            if not conversation.incognito:
                try:
                    from nexus_core.services import context_manager

                    pending_count = await context_manager.message_count_since_summary(session, conversation.id)
                    if pending_count >= settings.context_summarize_threshold:
                        await mq.publish_job(mq.RK_CONTEXT, {
                            "job_type": "summarize_conversation",
                            "conversation_id": str(conversation.id)})
                    if settings.memory_extraction_enabled:
                        await mq.publish_job(mq.RK_CONTEXT, {
                            "job_type": "extract_memories",
                            "conversation_id": str(conversation.id)})
                except Exception:
                    log.exception("failed to enqueue context maintenance")

        except ExecutionCancelled:
            execution.status = ExecutionStatus.CANCELLED
            execution.completed_at = _utcnow()
            await session.commit()
            await emitter.emit("execution.cancelled", {})
        except Exception as exc:
            log.exception("execution failed", extra={"execution_id": execution_id})
            execution.status = ExecutionStatus.FAILED
            execution.error_message = str(exc)[:2000]
            execution.completed_at = _utcnow()
            await session.commit()
            await emitter.emit("execution.failed", {"error": str(exc)[:500]})


async def handle_maintenance_job(payload: dict) -> None:
    """Context management jobs — small, low-priority, executed only when the
    event loop is free from user executions (separate queue, prefetch=1)."""
    job_type = payload.get("job_type")
    settings = get_settings()
    sessionmaker = get_sessionmaker()
    async with sessionmaker() as session:
        if job_type == "summarize_conversation":
            from nexus_core.services import context_manager

            await context_manager.summarize_conversation(session, uuid.UUID(payload["conversation_id"]))
        elif job_type == "extract_memories":
            from nexus_core.services import context_manager

            await context_manager.extract_memories(session, uuid.UUID(payload["conversation_id"]))
        else:
            log.warning("unknown maintenance job", extra={"job_type": job_type})


async def _embed_for_cache(query: str) -> list[float] | None:
    try:
        from nexus_core.clients import embeddings_client

        return await embeddings_client.embed_query(query)
    except Exception:
        return None


async def handle_agent_job(payload: dict) -> None:
    await run_execution(payload)


async def main() -> None:
    settings = get_settings()
    setup_logging(settings.log_level)
    log.info("starting agent-worker", extra={"crew_enabled": settings.crew_research_enabled})

    init_engine(settings.database_url, pool_size=5)
    init_redis(settings.redis_url)
    from nexus_core.clients.qdrant_client import init_qdrant

    init_qdrant()
    await mq.connect(settings.rabbitmq_url)

    stop = asyncio.Event()

    async def consumer_loop() -> None:
        while not stop.is_set():
            try:
                await mq.consume(mq.QUEUE_AGENT, handle_agent_job)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("agent consumer crashed — restarting in 5s")
                await asyncio.sleep(5)
                await mq.connect(settings.rabbitmq_url)

    async def maintenance_loop() -> None:
        """Low-priority context management consumer (prefetch=1 via qos on its queue)."""
        while not stop.is_set():
            try:
                await mq.consume(mq.QUEUE_MAINTENANCE, handle_maintenance_job)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("maintenance consumer crashed — restarting in 10s")
                await asyncio.sleep(10)
                await mq.connect(settings.rabbitmq_url)

    task = asyncio.create_task(consumer_loop())
    maintenance_task = asyncio.create_task(maintenance_loop())
    with contextlib.suppress(KeyboardInterrupt):
        await stop.wait()
    task.cancel()
    maintenance_task.cancel()


if __name__ == "__main__":
    asyncio.run(main())
