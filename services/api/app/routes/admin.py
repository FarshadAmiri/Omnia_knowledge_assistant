"""Admin: users, audit logs (platform admin / org admin scoped)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, or_, select

from nexus_core.db import models

from app.deps import ApiError, PaginationDep, PrincipalDep, SessionDep
from app.serializers import user_dto

router = APIRouter(prefix="/admin", tags=["admin"])


def _require_admin(principal) -> None:
    if not principal.is_platform_admin:
        raise ApiError(403, "forbidden", "Platform admin required")


class UpdateUserRequest(BaseModel):
    is_active: bool | None = None


@router.get("/users")
async def list_users(pagination: PaginationDep, principal: PrincipalDep, session: SessionDep,
                     q: str | None = None) -> dict:
    _require_admin(principal)
    query = select(models.User).order_by(models.User.created_at.desc())
    count_query = select(func.count()).select_from(models.User)
    if q:
        pattern = f"%{q}%"
        condition = or_(models.User.email.ilike(pattern), models.User.full_name.ilike(pattern))
        query = query.where(condition)
        count_query = count_query.where(condition)
    total = await session.scalar(count_query)
    users = (await session.scalars(query.offset(pagination.offset).limit(pagination.page_size))).all()
    return {"items": [user_dto(u) for u in users], "total": total,
            "page": pagination.page, "page_size": pagination.page_size}


@router.patch("/users/{user_id}")
async def update_user(user_id: uuid.UUID, body: UpdateUserRequest, principal: PrincipalDep,
                      session: SessionDep) -> dict:
    _require_admin(principal)
    user = await session.get(models.User, user_id)
    if user is None:
        raise ApiError(404, "not_found", "User not found")
    if body.is_active is not None:
        user.is_active = body.is_active
    await session.commit()
    return user_dto(user)


@router.get("/audit-logs")
async def list_audit_logs(pagination: PaginationDep, principal: PrincipalDep, session: SessionDep,
                          limit: int = 100) -> dict:
    if principal.is_platform_admin:
        base = select(models.AuditLog).order_by(models.AuditLog.created_at.desc())
        count_query = select(func.count()).select_from(models.AuditLog)
    else:
        tenants = list(principal.memberships)
        if not tenants:
            return {"items": [], "total": 0, "page": pagination.page, "page_size": pagination.page_size}
        base = (select(models.AuditLog).where(models.AuditLog.tenant_id.in_(tenants))
                .order_by(models.AuditLog.created_at.desc()))
        count_query = (select(func.count()).select_from(models.AuditLog)
                       .where(models.AuditLog.tenant_id.in_(tenants)))
    total = await session.scalar(count_query)
    logs = (await session.scalars(base.limit(min(limit, 500)))).all()
    items = [{
        "id": str(l.id), "tenant_id": str(l.tenant_id) if l.tenant_id else None,
        "actor_id": str(l.actor_id) if l.actor_id else None, "actor_email": l.actor_email,
        "action": l.action, "resource_type": l.resource_type, "resource_id": l.resource_id,
        "metadata": l.metadata_json or {}, "created_at": l.created_at.isoformat(),
    } for l in logs]
    return {"items": items, "total": total, "page": pagination.page, "page_size": pagination.page_size}


@router.get("/organizations/{org_id}/usage")
async def org_usage(org_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> dict:
    if not principal.is_platform_admin and org_id not in principal.memberships:
        raise ApiError(403, "forbidden", "Not your organization")
    members = (await session.scalars(select(models.OrganizationMember).where(
        models.OrganizationMember.organization_id == org_id))).all()
    executions = await session.scalar(
        select(func.count()).select_from(models.Execution)
        .join(models.Conversation, models.Conversation.id == models.Execution.conversation_id)
        .where(models.Conversation.tenant_id == org_id))
    tokens = await session.scalar(
        select(func.coalesce(func.sum(models.UsageRecord.prompt_tokens + models.UsageRecord.completion_tokens), 0))
        .where(models.UsageRecord.tenant_id == org_id))
    return {"organization_id": str(org_id), "members": len(members), "executions": executions,
            "tokens": int(tokens or 0)}


class CreateUserRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    full_name: str = Field(min_length=1, max_length=200)
    is_platform_admin: bool = False


class PatchUserRequest(BaseModel):
    full_name: str | None = Field(default=None, min_length=1, max_length=200)
    is_active: bool | None = None
    password: str | None = Field(default=None, min_length=8, max_length=128)
    is_platform_admin: bool | None = None


class SetOrgRoleRequest(BaseModel):
    organization_id: str
    role: str


@router.post("/users", status_code=201)
async def create_user(body: CreateUserRequest, principal: PrincipalDep, session: SessionDep) -> dict:
    """Create a user directly (admin panel). Password policy applies."""
    _require_admin(principal)
    from nexus_core.security import hash_password, validate_password_strength

    reason = validate_password_strength(body.password)
    if reason:
        raise ApiError(422, "validation_error", reason)
    existing = (await session.scalars(select(models.User).where(models.User.email == body.email.lower()))).first()
    if existing:
        raise ApiError(409, "conflict", "Email already registered")
    user = models.User(email=body.email.lower(), password_hash=hash_password(body.password),
                       full_name=body.full_name, is_platform_admin=body.is_platform_admin)
    session.add(user)
    await session.commit()
    await nexus_audit(session, principal, "admin.user.created", resource_id=user.id,
                      metadata={"email": user.email, "is_platform_admin": user.is_platform_admin})
    return user_dto(user)


@router.patch("/users/{user_id}")
async def patch_user(user_id: uuid.UUID, body: PatchUserRequest, principal: PrincipalDep,
                     session: SessionDep) -> dict:
    _require_admin(principal)
    from nexus_core.security import hash_password, validate_password_strength

    user = await session.get(models.User, user_id)
    if user is None:
        raise ApiError(404, "not_found", "User not found")
    changes = {}
    if body.full_name is not None:
        user.full_name = body.full_name
        changes["full_name"] = True
    if body.is_active is not None:
        user.is_active = body.is_active
        changes["is_active"] = body.is_active
    if body.is_platform_admin is not None and principal.is_platform_admin:
        user.is_platform_admin = body.is_platform_admin
        changes["is_platform_admin"] = body.is_platform_admin
    if body.password is not None:
        reason = validate_password_strength(body.password)
        if reason:
            raise ApiError(422, "validation_error", reason)
        user.password_hash = hash_password(body.password)
        # revoke all refresh tokens on password reset
        from sqlalchemy import update as sa_update

        await session.execute(sa_update(models.RefreshToken)
                              .where(models.RefreshToken.user_id == user_id)
                              .values(revoked_at=__import__("datetime").datetime.now(__import__("datetime").UTC)))
        changes["password_reset"] = True
    await session.commit()
    await session.refresh(user)  # reload server-generated updated_at
    await nexus_audit(session, principal, "admin.user.updated", resource_id=user_id, metadata=changes)
    return user_dto(user)


@router.patch("/users/{user_id}/org-role")
async def set_org_role(user_id: uuid.UUID, body: SetOrgRoleRequest, principal: PrincipalDep,
                       session: SessionDep) -> dict:
    """Set a user's role inside an organization (platform admin, or org_admin for their own org)."""
    from nexus_core.db.models import ROLES, Role
    from nexus_core.security import AuthorizationService

    org_id = uuid.UUID(body.organization_id)
    if not principal.is_platform_admin:
        if principal.memberships.get(org_id) != Role.ORG_ADMIN:
            raise ApiError(403, "forbidden", "Only platform admins or org admins can change roles")
    if body.role not in ROLES:
        raise ApiError(422, "validation_error", f"Role must be one of {ROLES}")
    member = (await session.scalars(
        select(models.OrganizationMember).where(
            models.OrganizationMember.organization_id == org_id,
            models.OrganizationMember.user_id == user_id))).first()
    if member is None:
        raise ApiError(404, "not_found", "User is not a member of that organization")
    member.role = body.role
    await session.commit()
    await nexus_audit(session, principal, "admin.user.role_changed", resource_id=user_id,
                      metadata={"organization_id": str(org_id), "role": body.role})
    return {"user_id": str(user_id), "organization_id": str(org_id), "role": member.role}


def nexus_audit(session, principal, action, resource_id=None, metadata=None):
    from nexus_core.services.audit import audit

    return audit(session, action, actor_id=principal.user_id, actor_email=principal.email,
                 resource_type="admin", resource_id=str(resource_id) if resource_id else None,
                 metadata=metadata or {})
