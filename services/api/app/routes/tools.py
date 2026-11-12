"""Tool registry endpoint."""

from __future__ import annotations

from fastapi import APIRouter
from sqlalchemy import select

from nexus_core.db import models

from app.deps import PrincipalDep, SessionDep
from app.serializers import tool_dto

router = APIRouter(prefix="/tools", tags=["tools"])


@router.get("")
async def list_tools(principal: PrincipalDep, session: SessionDep) -> list[dict]:
    tools = (await session.scalars(select(models.Tool).order_by(models.Tool.name))).all()
    return [tool_dto(t, allowed_for_me=t.enabled) for t in tools]
