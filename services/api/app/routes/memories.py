"""User memories: view, search, edit, delete (extraction happens in the
context-management maintenance queue — never inline with a query)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select

from nexus_core.db import models

from app.deps import ApiError, PaginationDep, PrincipalDep, SessionDep

router = APIRouter(prefix="/memories", tags=["memories"])


class UpdateMemoryRequest(BaseModel):
    content: str = Field(min_length=1, max_length=500)


async def _owned_memory(session, principal, memory_id: uuid.UUID) -> models.Memory:
    memory = await session.get(models.Memory, memory_id)
    if memory is None or memory.user_id != principal.user_id:
        raise ApiError(404, "not_found", "Memory not found")
    return memory


@router.get("")
async def list_memories(pagination: PaginationDep, principal: PrincipalDep, session: SessionDep,
                        q: str | None = None) -> dict:
    query = (
        select(models.Memory)
        .where(models.Memory.user_id == principal.user_id)
        .order_by(models.Memory.updated_at.desc())
    )
    count_query = (
        select(func.count()).select_from(models.Memory)
        .where(models.Memory.user_id == principal.user_id)
    )
    if q:
        condition = models.Memory.content.ilike(f"%{q}%")
        query = query.where(condition)
        count_query = count_query.where(condition)
    total = await session.scalar(count_query)
    rows = (await session.scalars(query.offset(pagination.offset).limit(pagination.page_size))).all()
    items = [{
        "id": str(m.id),
        "content": m.content,
        "source": m.source,
        "conversation_id": str(m.conversation_id) if m.conversation_id else None,
        "created_at": m.created_at.isoformat(),
        "updated_at": m.updated_at.isoformat(),
    } for m in rows]
    return {"items": items, "total": total, "page": pagination.page, "page_size": pagination.page_size}


@router.patch("/{memory_id}")
async def update_memory(memory_id: uuid.UUID, body: UpdateMemoryRequest,
                        principal: PrincipalDep, session: SessionDep) -> dict:
    memory = await _owned_memory(session, principal, memory_id)
    memory.content = body.content.strip()
    memory.source = "manual"
    await session.commit()
    return {"id": str(memory.id), "content": memory.content, "source": memory.source}


@router.delete("/{memory_id}", status_code=204)
async def delete_memory(memory_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> None:
    memory = await _owned_memory(session, principal, memory_id)
    await session.delete(memory)
    await session.commit()
