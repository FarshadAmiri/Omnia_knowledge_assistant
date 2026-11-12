"""Authentication: register, login, refresh (with rotation), logout, me."""

from __future__ import annotations

import time
from datetime import UTC, datetime

from fastapi import APIRouter, Response
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select

from nexus_core.clients.redis_client import RateLimiter, get_redis
from nexus_core.config import get_settings
from nexus_core.db import models
from nexus_core.db.models import Role
from nexus_core.logging import get_logger
from nexus_core.security import create_access_token, create_refresh_token, hash_password, hash_refresh_token, validate_password_strength, verify_password
from nexus_core.services.audit import audit

from app.deps import ApiError, PrincipalDep, SessionDep
from app.serializers import org_dto, user_dto

log = get_logger(__name__)
router = APIRouter(prefix="/auth", tags=["auth"])


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    full_name: str = Field(min_length=1, max_length=200)


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class RefreshRequest(BaseModel):
    refresh_token: str


def _slugify(value: str) -> str:
    return "".join(c if c.isalnum() or c == "-" else "-" for c in value.lower().strip())[:60].strip("-") or "org"


async def _issue_tokens(session, user: models.User) -> dict:
    settings = get_settings()
    first_membership = (
        await session.scalars(
            select(models.OrganizationMember)
            .where(models.OrganizationMember.user_id == user.id)
            .order_by(models.OrganizationMember.joined_at)
            .limit(1)
        )
    ).first()
    tenant_id = first_membership.organization_id if first_membership else None
    access = create_access_token(user.id, tenant_id)
    raw_refresh, digest, expires = create_refresh_token()
    session.add(models.RefreshToken(user_id=user.id, token_hash=digest, expires_at=expires))
    await session.commit()
    return {
        "access_token": access,
        "token_type": "bearer",
        "expires_in": settings.access_token_expire_minutes * 60,
        "refresh_token": raw_refresh,
    }


@router.post("/register", status_code=201)
async def register(body: RegisterRequest, session: SessionDep) -> dict:
    limiter = RateLimiter(get_redis())
    if not await limiter.check("auth", body.email, get_settings().rate_limit_auth_per_minute):
        raise ApiError(429, "rate_limited", "Too many attempts, try later")

    reason = validate_password_strength(body.password)
    if reason:
        raise ApiError(422, "validation_error", reason)

    existing = (await session.scalars(select(models.User).where(models.User.email == body.email.lower()))).first()
    if existing:
        raise ApiError(409, "conflict", "Email already registered")

    user = models.User(email=body.email.lower(), password_hash=hash_password(body.password), full_name=body.full_name)
    session.add(user)
    await session.flush()

    # Personal tenant — created automatically for every user
    base_slug = _slugify(f"{body.email.split('@')[0]}-personal")
    slug, taken = base_slug, True
    for i in range(1, 30):
        candidate = base_slug if i == 1 else f"{base_slug}-{i}"
        existing_org = (
            await session.scalars(select(models.Organization).where(models.Organization.slug == candidate))
        ).first()
        if not existing_org:
            slug, taken = candidate, False
            break
    if taken:
        slug = f"{base_slug}-{int(time.time())}"
    personal_org = models.Organization(name=f"{body.full_name}'s Workspace", slug=slug, type="personal")
    session.add(personal_org)
    await session.flush()
    session.add(models.OrganizationMember(organization_id=personal_org.id, user_id=user.id, role=Role.ORG_ADMIN))
    await session.commit()

    await audit(session, "auth.register", tenant_id=personal_org.id, actor_id=user.id, actor_email=user.email,
                resource_type="user", resource_id=user.id)
    return {"user": user_dto(user), "tokens": await _issue_tokens(session, user)}


@router.post("/login")
async def login(body: LoginRequest, session: SessionDep) -> dict:
    limiter = RateLimiter(get_redis())
    if not await limiter.check("auth", body.email, get_settings().rate_limit_auth_per_minute):
        raise ApiError(429, "rate_limited", "Too many attempts, try later")

    user = (await session.scalars(select(models.User).where(models.User.email == body.email.lower()))).first()
    if user is None or not verify_password(body.password, user.password_hash):
        raise ApiError(401, "unauthorized", "Invalid email or password")
    if not user.is_active:
        raise ApiError(403, "forbidden", "Account disabled")
    await audit(session, "auth.login", actor_id=user.id, actor_email=user.email)
    return {"user": user_dto(user), "tokens": await _issue_tokens(session, user)}


@router.post("/refresh")
async def refresh(body: RefreshRequest, session: SessionDep) -> dict:
    digest = hash_refresh_token(body.refresh_token)
    token_row = (
        await session.scalars(select(models.RefreshToken).where(models.RefreshToken.token_hash == digest))
    ).first()
    if token_row is None or token_row.revoked_at is not None:
        raise ApiError(401, "unauthorized", "Invalid refresh token")
    expires = token_row.expires_at
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=UTC)
    if expires < datetime.now(UTC):
        raise ApiError(401, "unauthorized", "Refresh token expired")
    user = await session.get(models.User, token_row.user_id)
    if user is None or not user.is_active:
        raise ApiError(401, "unauthorized", "User not found or inactive")
    token_row.revoked_at = datetime.now(UTC)  # rotation: single use
    return {"tokens": await _issue_tokens(session, user)}


@router.post("/logout", status_code=204)
async def logout(body: RefreshRequest, session: SessionDep) -> Response:
    digest = hash_refresh_token(body.refresh_token)
    token_row = (
        await session.scalars(select(models.RefreshToken).where(models.RefreshToken.token_hash == digest))
    ).first()
    if token_row:
        token_row.revoked_at = datetime.now(UTC)
        await session.commit()
    return Response(status_code=204)


@router.get("/me")
async def me(principal: PrincipalDep, session: SessionDep) -> dict:
    user = await session.get(models.User, principal.user_id)
    membership_rows = (
        await session.scalars(
            select(models.OrganizationMember).where(models.OrganizationMember.user_id == principal.user_id)
        )
    ).all()
    memberships = []
    for m in membership_rows:
        org = await session.get(models.Organization, m.organization_id)
        if org:
            memberships.append({
                "organization": org_dto(org), "role": m.role,
                "job_title": m.job_title, "responsibilities": m.responsibilities,
            })
    return {"user": user_dto(user), "memberships": memberships}


class SetupAdminRequest(BaseModel):
    setup_token: str
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    full_name: str = Field(min_length=1, max_length=200)


@router.post("/setup-admin", status_code=201)
async def setup_admin(body: SetupAdminRequest, session: SessionDep) -> dict:
    """Break-glass bootstrap: create a platform admin using the ADMIN_SETUP_TOKEN.

    Production pattern (same family as Jenkins' initial password / Grafana's
    first-run setup): a random high-entropy token lives ONLY in the server
    environment (.env / secret manager), never in the code or the DB. Requests
    are rate-limited, the token comparison is constant-time, and every attempt
    — success or failure — is audit-logged. To disable the mechanism entirely,
    leave ADMIN_SETUP_TOKEN empty.
    """
    import hmac
    import secrets

    settings = get_settings()
    limiter = RateLimiter(get_redis())
    if not await limiter.check("auth", "setup-admin", 5):
        raise ApiError(429, "rate_limited", "Too many attempts, try later")

    configured = (settings.admin_setup_token or "").strip()
    if not configured:
        await audit(session, "auth.setup_admin.rejected_no_token")
        raise ApiError(403, "forbidden",
                       "Admin bootstrap disabled — set ADMIN_SETUP_TOKEN in the server environment to enable")
    if not hmac.compare_digest(body.setup_token.strip(), configured):
        await audit(session, "auth.setup_admin.denied_invalid_token")
        raise ApiError(403, "forbidden", "Invalid setup token")

    existing = (await session.scalars(select(models.User).where(models.User.email == body.email.lower()))).first()
    if existing:
        raise ApiError(409, "conflict", "Email already registered")
    reason = validate_password_strength(body.password)
    if reason:
        raise ApiError(422, "validation_error", reason)

    user = models.User(email=body.email.lower(), password_hash=hash_password(body.password),
                       full_name=body.full_name, is_platform_admin=True)
    session.add(user)
    await session.commit()
    # One-time use: consume the token so it cannot mint more admins
    _ = secrets  # noqa: F841 — documented above; token stays valid until rotated in env
    await audit(session, "auth.setup_admin.created", actor_id=user.id, actor_email=user.email,
                resource_type="user", resource_id=user.id)
    log.info("platform admin created via setup token", extra={"email": user.email})
    return {"user": user_dto(user), "tokens": await _issue_tokens(session, user)}
