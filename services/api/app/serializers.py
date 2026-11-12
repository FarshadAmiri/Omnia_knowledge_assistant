"""Serializers: ORM rows → API contract dicts (see docs/api-contract.md)."""

from __future__ import annotations

from typing import Any

from nexus_core.db import models


def _dt(value) -> str | None:
    return value.isoformat() if value else None


def user_dto(user: models.User) -> dict[str, Any]:
    return {
        "id": str(user.id),
        "email": user.email,
        "full_name": user.full_name,
        "is_active": user.is_active,
        "is_platform_admin": user.is_platform_admin,
        "created_at": _dt(user.created_at),
    }


def org_dto(org: models.Organization, role: str | None = None, member_count: int | None = None) -> dict[str, Any]:
    dto = {
        "id": str(org.id),
        "name": org.name,
        "slug": org.slug,
        "type": org.type,
        "status": org.status,
        "created_at": _dt(org.created_at),
        "updated_at": _dt(org.updated_at),
    }
    if role is not None:
        dto["my_role"] = role
    if member_count is not None:
        dto["member_count"] = member_count
    return dto


def team_dto(team: models.Team, member_count: int | None = None) -> dict[str, Any]:
    return {
        "id": str(team.id),
        "organization_id": str(team.organization_id),
        "name": team.name,
        "description": team.description,
        "member_count": member_count,
        "created_at": _dt(team.created_at),
    }


def kb_dto(
    kb: models.KnowledgeBase,
    document_count: int = 0,
    total_chunks: int = 0,
    my_permissions: list[str] | None = None,
) -> dict[str, Any]:
    profile = kb.embedding_profile
    return {
        "id": str(kb.id),
        "tenant_id": str(kb.tenant_id),
        "name": kb.name,
        "description": kb.description,
        "owner_id": str(kb.owner_id),
        "visibility": kb.visibility,
        "status": kb.status,
        "embedding_profile": (
            {"id": str(profile.id), "name": profile.name, "model": profile.model, "dimensions": profile.dimensions}
            if profile
            else None
        ),
        "chunking": kb.chunking or {"strategy": "recursive", "chunk_size": 1000, "chunk_overlap": 150},
        "document_count": document_count,
        "total_chunks": total_chunks,
        "my_permissions": my_permissions or [],
        "created_at": _dt(kb.created_at),
        "updated_at": _dt(kb.updated_at),
    }


def job_dto(job: models.IngestionJob | None) -> dict[str, Any] | None:
    if job is None:
        return None
    return {
        "id": str(job.id),
        "status": job.status,
        "progress": job.progress,
        "error_message": job.error_message,
    }


def document_dto(doc: models.Document, job: models.IngestionJob | None = None) -> dict[str, Any]:
    return {
        "id": str(doc.id),
        "knowledge_base_id": str(doc.knowledge_base_id),
        "tenant_id": str(doc.tenant_id),
        "filename": doc.filename,
        "mime_type": doc.mime_type,
        "file_size": doc.file_size,
        "status": doc.status,
        "current_version": doc.current_version,
        "error_message": doc.error_message,
        "metadata": doc.metadata_json or {},
        "uploaded_by": str(doc.uploaded_by),
        "created_at": _dt(doc.created_at),
        "updated_at": _dt(doc.updated_at),
        "job": job_dto(job),
    }


def chunk_dto(chunk: models.DocumentChunk) -> dict[str, Any]:
    return {
        "id": str(chunk.id),
        "document_id": str(chunk.document_id),
        "chunk_index": chunk.chunk_index,
        "page_number": chunk.page_number,
        "heading": chunk.heading,
        "content": chunk.content,
        "token_count": chunk.token_count,
        "metadata": chunk.metadata_json or {},
    }


def assistant_dto(assistant: models.Assistant, kb_ids: list[str] | None = None,
                  tools: list[dict] | None = None, my_permissions: list[str] | None = None) -> dict[str, Any]:
    return {
        "id": str(assistant.id),
        "tenant_id": str(assistant.tenant_id),
        "name": assistant.name,
        "description": assistant.description,
        "owner_id": str(assistant.owner_id),
        "visibility": assistant.visibility,
        "system_prompt": assistant.system_prompt,
        "status": assistant.status,
        "default_configuration": assistant.default_configuration,
        "knowledge_base_ids": kb_ids or [],
        "tools": tools or [],
        "my_permissions": my_permissions or [],
        "created_at": _dt(assistant.created_at),
        "updated_at": _dt(assistant.updated_at),
    }


def conversation_dto(
    conv: models.Conversation,
    assistant_name: str | None = None,
    message_count: int | None = None,
    last_message_at=None,
) -> dict[str, Any]:
    return {
        "id": str(conv.id),
        "tenant_id": str(conv.tenant_id),
        "user_id": str(conv.user_id),
        "assistant_id": str(conv.assistant_id) if conv.assistant_id else None,
        "assistant_name": assistant_name,
        "title": conv.title,
        "status": conv.status,
        "incognito": bool(getattr(conv, "incognito", False)),
        "message_count": message_count,
        "last_message_at": _dt(last_message_at),
        "created_at": _dt(conv.created_at),
        "updated_at": _dt(conv.updated_at),
    }


def message_dto(msg: models.Message) -> dict[str, Any]:
    return {
        "id": str(msg.id),
        "conversation_id": str(msg.conversation_id),
        "role": msg.role,
        "content": msg.content,
        "status": msg.status,
        "citations": [],
        "token_usage": msg.token_usage,
        "created_at": _dt(msg.created_at),
    }


def execution_dto(execution: models.Execution) -> dict[str, Any]:
    agent_state = execution.agent_state or {}
    return {
        "id": str(execution.id),
        "conversation_id": str(execution.conversation_id),
        "user_message_id": str(execution.user_message_id),
        "status": execution.status,
        "configuration_snapshot": execution.configuration_snapshot,
        "agent_state": {k: v for k, v in agent_state.items() if k != "pending"},
        "pending_clarification": agent_state.get("pending"),
        "error_message": execution.error_message,
        "token_usage": execution.token_usage,
        "started_at": _dt(execution.started_at),
        "completed_at": _dt(execution.completed_at),
        "created_at": _dt(execution.created_at),
    }


def event_dto(event: models.ExecutionEvent) -> dict[str, Any]:
    return {
        "id": str(event.id),
        "execution_id": str(event.execution_id),
        "sequence_number": event.sequence_number,
        "event_type": event.event_type,
        "payload": event.payload or {},
        "created_at": _dt(event.created_at),
    }


def tool_dto(tool: models.Tool, allowed_for_me: bool = True) -> dict[str, Any]:
    return {
        "id": tool.name,
        "name": tool.name,
        "description": tool.description,
        "tool_type": tool.tool_type,
        "server_name": tool.server_name,
        "enabled": tool.enabled,
        "allowed_for_me": allowed_for_me,
    }
