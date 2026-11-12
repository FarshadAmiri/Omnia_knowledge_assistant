"""Assistants: CRUD, knowledge base assignment, tool permissions."""

from __future__ import annotations

import uuid

from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy import select

from nexus_core.db import models
from nexus_core.db.models import Permission
from nexus_core.schemas.common import ConversationConfig
from nexus_core.security import AuthorizationService
from nexus_core.services.audit import audit

from app.deps import ApiError, PrincipalDep, SessionDep
from app.serializers import assistant_dto

router = APIRouter(prefix="/assistants", tags=["assistants"])


class CreateAssistantRequest(BaseModel):
    organization_id: str
    name: str = Field(min_length=1, max_length=200)
    description: str | None = None
    system_prompt: str | None = None
    visibility: str = "private"
    default_configuration: ConversationConfig | None = None


class UpdateAssistantRequest(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    description: str | None = None
    system_prompt: str | None = None
    status: str | None = None
    default_configuration: ConversationConfig | None = None


class KBAssignRequest(BaseModel):
    knowledge_base_ids: list[str]


class ToolsAssignRequest(BaseModel):
    tools: list[dict]


async def _load_details(session, assistant: models.Assistant) -> tuple[list[str], list[dict]]:
    kb_rows = (await session.scalars(
        select(models.AssistantKnowledgeBase).where(models.AssistantKnowledgeBase.assistant_id == assistant.id))).all()
    tool_rows = (await session.scalars(
        select(models.AssistantToolPermission).where(models.AssistantToolPermission.assistant_id == assistant.id))).all()
    return (
        [str(r.knowledge_base_id) for r in kb_rows],
        [{"tool_id": r.tool_id, "enabled": r.enabled} for r in tool_rows],
    )


async def _permission_flags(session, principal, assistant: models.Assistant) -> list[str]:
    if assistant.owner_id == principal.user_id or principal.is_platform_admin:
        return ["read", "update", "delete", "manage"]
    role = principal.memberships.get(assistant.tenant_id)
    if role == "org_admin":
        return ["read", "update", "delete", "manage"]
    if assistant.visibility == "organization":
        return ["read"]
    return ["read"] if assistant.owner_id == principal.user_id else []


@router.get("")
async def list_assistants(principal: PrincipalDep, session: SessionDep,
                          organization_id: str | None = None) -> list[dict]:
    authz = AuthorizationService(session)
    result = []
    tenants = [uuid.UUID(organization_id)] if organization_id else list(principal.memberships)
    for tenant_id in tenants:
        try:
            await authz.assert_member(principal, tenant_id)
        except Exception:
            continue
        assistants = (await session.scalars(select(models.Assistant).where(
            models.Assistant.tenant_id == tenant_id))).all()
        for assistant in assistants:
            visible = (assistant.owner_id == principal.user_id or principal.is_platform_admin
                       or assistant.visibility == "organization"
                       or principal.memberships.get(tenant_id) == "org_admin")
            if visible:
                kb_ids, tools = await _load_details(session, assistant)
                result.append(assistant_dto(assistant, kb_ids, tools,
                                            await _permission_flags(session, principal, assistant)))
    return result


@router.post("", status_code=201)
async def create_assistant(body: CreateAssistantRequest, principal: PrincipalDep, session: SessionDep) -> dict:
    tenant_id = uuid.UUID(body.organization_id)
    authz = AuthorizationService(session)
    await authz.assert_member(principal, tenant_id)
    if body.visibility not in ("private", "organization"):
        raise ApiError(422, "validation_error", "visibility must be private or organization")
    assistant = models.Assistant(
        tenant_id=tenant_id, name=body.name, description=body.description,
        owner_id=principal.user_id, visibility=body.visibility,
        system_prompt=body.system_prompt,
        default_configuration=(body.default_configuration or ConversationConfig()).model_dump(mode="json"),
    )
    session.add(assistant)
    await session.commit()
    await audit(session, "assistant.created", tenant_id=tenant_id, actor_id=principal.user_id,
                actor_email=principal.email, resource_type="assistant", resource_id=assistant.id)
    return assistant_dto(assistant, [], [], ["read", "update", "delete", "manage"])


@router.get("/{assistant_id}")
async def get_assistant(assistant_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> dict:
    assistant = await session.get(models.Assistant, assistant_id)
    if assistant is None:
        raise ApiError(404, "not_found", "Assistant not found")
    await AuthorizationService(session).assert_assistant_access(principal, assistant, Permission.READ)
    kb_ids, tools = await _load_details(session, assistant)
    return assistant_dto(assistant, kb_ids, tools, await _permission_flags(session, principal, assistant))


@router.patch("/{assistant_id}")
async def update_assistant(assistant_id: uuid.UUID, body: UpdateAssistantRequest, principal: PrincipalDep,
                           session: SessionDep) -> dict:
    assistant = await session.get(models.Assistant, assistant_id)
    if assistant is None:
        raise ApiError(404, "not_found", "Assistant not found")
    await AuthorizationService(session).assert_assistant_access(principal, assistant, Permission.UPDATE)
    if body.name is not None:
        assistant.name = body.name
    if body.description is not None:
        assistant.description = body.description
    if body.system_prompt is not None:
        assistant.system_prompt = body.system_prompt
    if body.status is not None:
        if body.status not in ("active", "disabled"):
            raise ApiError(422, "validation_error", "status must be active or disabled")
        assistant.status = body.status
    if body.default_configuration is not None:
        assistant.default_configuration = body.default_configuration.model_dump(mode="json")
    await session.commit()
    await session.refresh(assistant)  # reload server-generated updated_at
    kb_ids, tools = await _load_details(session, assistant)
    return assistant_dto(assistant, kb_ids, tools, await _permission_flags(session, principal, assistant))


@router.delete("/{assistant_id}", status_code=204)
async def delete_assistant(assistant_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> None:
    assistant = await session.get(models.Assistant, assistant_id)
    if assistant is None:
        raise ApiError(404, "not_found", "Assistant not found")
    await AuthorizationService(session).assert_assistant_access(principal, assistant, Permission.DELETE)
    await session.delete(assistant)
    await session.commit()
    await audit(session, "assistant.deleted", tenant_id=assistant.tenant_id, actor_id=principal.user_id,
                actor_email=principal.email, resource_type="assistant", resource_id=assistant_id)


@router.put("/{assistant_id}/knowledge-bases")
async def assign_knowledge_bases(assistant_id: uuid.UUID, body: KBAssignRequest, principal: PrincipalDep,
                                 session: SessionDep) -> dict:
    assistant = await session.get(models.Assistant, assistant_id)
    if assistant is None:
        raise ApiError(404, "not_found", "Assistant not found")
    await AuthorizationService(session).assert_assistant_access(principal, assistant, Permission.MANAGE)

    authz = AuthorizationService(session)
    granted = await authz.authorized_knowledge_bases(principal, assistant.tenant_id, Permission.READ)
    requested = [uuid.UUID(k) for k in body.knowledge_base_ids]
    denied = [str(k) for k in requested if k not in granted]
    if denied:
        raise ApiError(403, "forbidden", f"Cannot attach unauthorized knowledge bases: {denied}")

    for row in (await session.scalars(select(models.AssistantKnowledgeBase).where(
            models.AssistantKnowledgeBase.assistant_id == assistant_id))).all():
        await session.delete(row)
    for kb_id in requested:
        session.add(models.AssistantKnowledgeBase(assistant_id=assistant_id, knowledge_base_id=kb_id))
    await session.commit()
    return {"knowledge_base_ids": [str(k) for k in requested]}


@router.put("/{assistant_id}/tools")
async def assign_tools(assistant_id: uuid.UUID, body: ToolsAssignRequest, principal: PrincipalDep,
                       session: SessionDep) -> dict:
    assistant = await session.get(models.Assistant, assistant_id)
    if assistant is None:
        raise ApiError(404, "not_found", "Assistant not found")
    await AuthorizationService(session).assert_assistant_access(principal, assistant, Permission.MANAGE)

    known = {t.name for t in (await session.scalars(select(models.Tool).where(models.Tool.enabled.is_(True)))).all()}
    for entry in body.tools:
        if entry.get("tool_id") not in known:
            raise ApiError(422, "validation_error", f"Unknown tool: {entry.get('tool_id')}")

    for row in (await session.scalars(select(models.AssistantToolPermission).where(
            models.AssistantToolPermission.assistant_id == assistant_id))).all():
        await session.delete(row)
    for entry in body.tools:
        session.add(models.AssistantToolPermission(
            assistant_id=assistant_id, tool_id=entry["tool_id"],
            enabled=bool(entry.get("enabled", True))))
    await session.commit()
    return {"tools": body.tools}
