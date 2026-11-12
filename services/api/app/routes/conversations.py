"""Conversations: CRUD, messages, configuration versioning."""

from __future__ import annotations

import uuid

from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from nexus_core.db import models
from nexus_core.db.models import Permission
from nexus_core.schemas.common import ConversationConfig
from nexus_core.security import AuthorizationService
from nexus_core.services.audit import audit

from app.deps import ApiError, PrincipalDep, SessionDep
from app.serializers import conversation_dto, message_dto

router = APIRouter(prefix="/conversations", tags=["conversations"])


class CreateConversationRequest(BaseModel):
    title: str | None = Field(default=None, max_length=300)
    assistant_id: str | None = None
    organization_id: str | None = None
    incognito: bool = False


class UpdateConversationRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    incognito: bool | None = None


class UpdateConfigRequest(BaseModel):
    """Accepted shape: the ConversationConfig object itself (per docs/api-contract.md).
    Kept for OpenAPI documentation clarity; the route body IS a ConversationConfig."""
    model_config = {"extra": "allow"}


async def _owned_conversation(session, principal, conversation_id: uuid.UUID) -> models.Conversation:
    conversation = await session.get(models.Conversation, conversation_id)
    if conversation is None:
        raise ApiError(404, "not_found", "Conversation not found")
    if conversation.user_id != principal.user_id and not principal.is_platform_admin:
        raise ApiError(403, "forbidden", "Not your conversation")
    return conversation


@router.get("")
async def list_conversations(principal: PrincipalDep, session: SessionDep,
                             assistant_id: str | None = None, q: str | None = None) -> list[dict]:
    query = (
        select(models.Conversation)
        .where(models.Conversation.user_id == principal.user_id)
        .order_by(models.Conversation.updated_at.desc())
        .limit(200)
    )
    if assistant_id:
        query = query.where(models.Conversation.assistant_id == uuid.UUID(assistant_id))
    if q:
        query = query.where(models.Conversation.title.ilike(f"%{q}%"))
    conversations = (await session.scalars(query)).all()
    result = []
    for conv in conversations:
        message_count = await session.scalar(
            select(func.count()).where(models.Message.conversation_id == conv.id))
        last_message = (
            await session.scalars(
                select(models.Message).where(models.Message.conversation_id == conv.id)
                .order_by(models.Message.created_at.desc()).limit(1)
            )
        ).first()
        assistant_name = None
        if conv.assistant_id:
            assistant = await session.get(models.Assistant, conv.assistant_id)
            assistant_name = assistant.name if assistant else None
        result.append(conversation_dto(conv, assistant_name, message_count,
                                       last_message.created_at if last_message else None))
    return result


@router.post("", status_code=201)
async def create_conversation(body: CreateConversationRequest, principal: PrincipalDep, session: SessionDep) -> dict:
    assistant = None
    tenant_id: uuid.UUID | None = None
    if body.assistant_id:
        assistant = await session.get(models.Assistant, uuid.UUID(body.assistant_id))
        if assistant is None:
            raise ApiError(404, "not_found", "Assistant not found")
        await AuthorizationService(session).assert_assistant_access(principal, assistant, Permission.READ)
        tenant_id = assistant.tenant_id
    elif body.organization_id:
        tenant_id = uuid.UUID(body.organization_id)
        await AuthorizationService(session).assert_member(principal, tenant_id)
    else:
        if not principal.memberships:
            raise ApiError(422, "validation_error", "No organization membership")
        tenant_id = next(iter(principal.memberships))

    conversation = models.Conversation(
        tenant_id=tenant_id, user_id=principal.user_id,
        assistant_id=assistant.id if assistant else None,
        title=body.title or "New conversation",
        incognito=bool(body.incognito),
    )
    session.add(conversation)
    await session.flush()
    session.add(models.ConversationConfiguration(
        conversation_id=conversation.id, version=1,
        configuration=ConversationConfig().model_dump(mode="json"), created_by=principal.user_id))
    await session.commit()
    return conversation_dto(conversation, assistant.name if assistant else None, 0, None)


@router.get("/{conversation_id}")
async def get_conversation(conversation_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> dict:
    conv = await _owned_conversation(session, principal, conversation_id)
    assistant_name = None
    if conv.assistant_id:
        assistant = await session.get(models.Assistant, conv.assistant_id)
        assistant_name = assistant.name if assistant else None
    message_count = await session.scalar(select(func.count()).where(models.Message.conversation_id == conv.id))
    return conversation_dto(conv, assistant_name, message_count)


@router.patch("/{conversation_id}")
async def update_conversation(conversation_id: uuid.UUID, body: UpdateConversationRequest,
                              principal: PrincipalDep, session: SessionDep) -> dict:
    conv = await _owned_conversation(session, principal, conversation_id)
    if body.title is not None:
        conv.title = body.title
    if body.incognito is not None:
        conv.incognito = bool(body.incognito)
    await session.commit()
    await session.refresh(conv)  # reload server-generated updated_at (avoid sync lazy refresh)
    return conversation_dto(conv)


@router.delete("/{conversation_id}", status_code=204)
async def delete_conversation(conversation_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> None:
    conv = await _owned_conversation(session, principal, conversation_id)
    await session.delete(conv)
    await session.commit()


@router.get("/{conversation_id}/messages")
async def list_messages(conversation_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> list[dict]:
    conv = await _owned_conversation(session, principal, conversation_id)
    messages = (await session.scalars(
        select(models.Message).where(models.Message.conversation_id == conv.id)
        .order_by(models.Message.created_at, models.Message.created_at))).all()
    return [message_dto(m) for m in messages]


async def _current_config(session, conversation: models.Conversation) -> tuple[ConversationConfig, int]:
    row = (
        await session.scalars(
            select(models.ConversationConfiguration)
            .where(models.ConversationConfiguration.conversation_id == conversation.id)
            .order_by(models.ConversationConfiguration.version.desc())
            .limit(1)
        )
    ).first()
    if row is None:
        return ConversationConfig(), 0
    return ConversationConfig(**row.configuration), row.version


@router.get("/{conversation_id}/configuration")
async def get_configuration(conversation_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> dict:
    conv = await _owned_conversation(session, principal, conversation_id)
    config, version = await _current_config(session, conv)
    return {"configuration": config.model_dump(mode="json"), "version": version}


@router.get("/{conversation_id}/configurations")
async def list_configurations(conversation_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> list[dict]:
    conv = await _owned_conversation(session, principal, conversation_id)
    rows = (await session.scalars(
        select(models.ConversationConfiguration)
        .where(models.ConversationConfiguration.conversation_id == conv.id)
        .order_by(models.ConversationConfiguration.version))).all()
    return [{"version": r.version, "configuration": r.configuration, "created_at": r.created_at.isoformat()} for r in rows]


@router.put("/{conversation_id}/configuration")
async def update_configuration(conversation_id: uuid.UUID, config: ConversationConfig,
                               principal: PrincipalDep, session: SessionDep) -> dict:
    conv = await _owned_conversation(session, principal, conversation_id)

    # Authorize selected knowledge bases NOW — config may only reference granted KBs.
    authz = AuthorizationService(session)
    if config.retrieval.knowledge_base_ids:
        granted = await authz.authorized_knowledge_bases(principal, conv.tenant_id, Permission.READ)
        requested = set(config.retrieval.knowledge_base_ids)
        denied = [str(k) for k in requested if k not in granted]
        if denied:
            raise ApiError(403, "forbidden", f"Configuration references unauthorized knowledge bases: {denied}")
        # Pinned documents must live inside the selected, authorized KBs
        if config.retrieval.document_ids:
            allowed_docs = set(
                await session.scalars(
                    select(models.Document.id).where(
                        models.Document.id.in_(config.retrieval.document_ids),
                        models.Document.knowledge_base_id.in_(requested),
                    )
                )
            )
            config.retrieval.document_ids = [d for d in config.retrieval.document_ids if d in allowed_docs]
    elif config.retrieval.document_ids:
        config.retrieval.document_ids = []  # documents pin to nothing without selected KBs

    # Tool toggles must reference enabled tools.
    enabled_tools = {t.name for t in (await session.scalars(
        select(models.Tool).where(models.Tool.enabled.is_(True)))).all()}
    tools_cfg = config.tools.model_dump()
    tool_flags = {"web_search_enabled": "web_search", "web_fetch_enabled": "web_fetch",
                  "calculator_enabled": "calculator", "datetime_enabled": "datetime",
                  "spreadsheet_enabled": "spreadsheet"}
    for flag, tool_name in tool_flags.items():
        if tools_cfg[flag] and tool_name not in enabled_tools:
            tools_cfg[flag] = False  # silently clamp to available tools; documented behaviour
    config.tools = type(config.tools)(**tools_cfg)

    current_config, current_version = await _current_config(session, conv)
    session.add(models.ConversationConfiguration(
        conversation_id=conv.id, version=current_version + 1,
        configuration=config.model_dump(mode="json"), created_by=principal.user_id))
    await session.commit()
    await audit(session, "conversation.configuration.updated", tenant_id=conv.tenant_id,
                actor_id=principal.user_id, actor_email=principal.email,
                resource_type="conversation", resource_id=conv.id,
                metadata={"version": current_version + 1})
    return {"configuration": config.model_dump(mode="json"), "version": current_version + 1}
