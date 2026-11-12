"""API dependencies: settings, DB session, authenticated principal, pagination."""

from __future__ import annotations

import uuid
from typing import Annotated

import jwt as pyjwt
from fastapi import Depends, Header, Query, WebSocket
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus_core.config import Settings, get_settings
from nexus_core.db import models
from nexus_core.db.session import get_session
from nexus_core.security import TokenError, AuthorizationService, Principal, decode_token
from nexus_core.security.permissions import AuthorizationError

SettingsDep = Annotated[Settings, Depends(get_settings)]
SessionDep = Annotated[AsyncSession, Depends(get_session)]


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, details: dict | None = None):
        self.status = status
        self.code = code
        self.message = message
        self.details = details or {}


async def build_principal(session: AsyncSession, token: str) -> Principal:
    try:
        payload = decode_token(token, expected_type="access")
    except TokenError as exc:
        raise ApiError(401, "unauthorized", str(exc)) from exc
    user_id = uuid.UUID(payload["sub"])
    user = await session.get(models.User, user_id)
    if user is None or not user.is_active:
        raise ApiError(401, "unauthorized", "User not found or inactive")
    memberships = (
        await session.scalars(
            select(models.OrganizationMember).where(models.OrganizationMember.user_id == user_id)
        )
    ).all()
    return Principal(
        user_id=user.id,
        email=user.email,
        is_platform_admin=user.is_platform_admin,
        memberships={m.organization_id: m.role for m in memberships},
    )


async def get_current_principal(
    session: SessionDep,
    authorization: Annotated[str | None, Header()] = None,
) -> Principal:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise ApiError(401, "unauthorized", "Missing bearer token")
    return await build_principal(session, authorization.split(" ", 1)[1].strip())


PrincipalDep = Annotated[Principal, Depends(get_current_principal)]


def authz(session: SessionDep) -> AuthorizationService:
    return AuthorizationService(session)


AuthzDep = Annotated[AuthorizationService, Depends(authz)]


class Pagination:
    def __init__(
        self,
        page: Annotated[int, Query(ge=1)] = 1,
        page_size: Annotated[int, Query(ge=1, le=100)] = 25,
    ):
        self.page = page
        self.page_size = page_size
        self.offset = (page - 1) * page_size


PaginationDep = Annotated[Pagination, Depends(Pagination)]


# ------------------------------------------------------------------ websocket auth
async def ws_principal(session: AsyncSession, websocket: WebSocket) -> Principal | None:
    token = websocket.query_params.get("token", "")
    if not token:
        await websocket.close(code=4401)
        return None
    try:
        return await build_principal(session, token)
    except ApiError:
        await websocket.close(code=4401)
        return None
    except AuthorizationError:
        await websocket.close(code=4403)
        return None
    except pyjwt.PyJWTError:
        await websocket.close(code=4401)
        return None
