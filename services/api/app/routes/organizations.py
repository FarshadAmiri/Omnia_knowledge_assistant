"""Organizations: CRUD, members, roles."""

from __future__ import annotations

import uuid

from fastapi import APIRouter
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select

from nexus_core.db import models
from nexus_core.db.models import Role, ROLES
from nexus_core.security.permissions import AuthorizationError

from app.deps import ApiError, AuthzDep, PrincipalDep, SessionDep
from app.serializers import org_dto, team_dto, user_dto

router = APIRouter(prefix="/organizations", tags=["organizations"])


class CreateOrgRequest(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    slug: str | None = Field(default=None, max_length=80)


class UpdateOrgRequest(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    status: str | None = None


class AddMemberRequest(BaseModel):
    email: EmailStr
    role: str = Role.MEMBER
    full_name: str | None = Field(default=None, max_length=200)
    password: str | None = Field(default=None, min_length=8, max_length=128)
    # when true and the email is unknown, create the account inline and add it to the org
    create_account: bool = False


class UpdateMemberRequest(BaseModel):
    role: str


@router.get("")
async def list_organizations(principal: PrincipalDep, session: SessionDep) -> list[dict]:
    rows = (
        await session.execute(
            select(models.OrganizationMember, models.Organization)
            .join(models.Organization, models.Organization.id == models.OrganizationMember.organization_id)
            .where(models.OrganizationMember.user_id == principal.user_id)
        )
    ).all()
    result = []
    for _member, org in rows:
        count = (
            await session.scalar(
                select(func.count()).where(models.OrganizationMember.organization_id == org.id)
            )
        )
        result.append(org_dto(org, role=principal.memberships.get(org.id), member_count=count))
    return result


@router.post("", status_code=201)
async def create_organization(body: CreateOrgRequest, principal: PrincipalDep, session: SessionDep) -> dict:
    slug = body.slug or "".join(c if c.isalnum() or c == "-" else "-" for c in body.name.lower().strip())[:60].strip("-")
    if not slug:
        raise ApiError(422, "validation_error", "Slug required")
    existing = (await session.scalars(select(models.Organization).where(models.Organization.slug == slug))).first()
    if existing:
        raise ApiError(409, "conflict", f"Slug '{slug}' already taken")
    org = models.Organization(name=body.name, slug=slug, type="organization")
    session.add(org)
    await session.flush()
    session.add(models.OrganizationMember(organization_id=org.id, user_id=principal.user_id, role=Role.ORG_ADMIN))
    await session.commit()
    return org_dto(org, role=Role.ORG_ADMIN, member_count=1)


@router.get("/{org_id}")
async def get_organization(org_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> dict:
    org = await session.get(models.Organization, org_id)
    if org is None:
        raise ApiError(404, "not_found", "Organization not found")
    await authz_for_org(session, principal, org)
    count = await session.scalar(select(func.count()).where(models.OrganizationMember.organization_id == org.id))
    return org_dto(org, role=principal.memberships.get(org.id) or ("org_admin" if principal.is_platform_admin else None), member_count=count)


async def authz_for_org(session, principal, org) -> str:
    role = principal.memberships.get(org.id)
    if role is None and not principal.is_platform_admin:
        raise AuthorizationError("Not a member of this organization")
    if role is None:
        role = Role.ORG_ADMIN
    return role


@router.patch("/{org_id}")
async def update_organization(org_id: uuid.UUID, body: UpdateOrgRequest, principal: PrincipalDep, session: SessionDep) -> dict:
    org = await session.get(models.Organization, org_id)
    if org is None:
        raise ApiError(404, "not_found", "Organization not found")
    from nexus_core.security import AuthorizationService

    authz_service = AuthorizationService(session)
    await authz_service.require_org_role(principal, org.id, Role.ORG_ADMIN)
    if body.name is not None:
        org.name = body.name
    if body.status is not None:
        org.status = body.status
    await session.commit()
    await session.refresh(org)  # reload server-generated updated_at
    return org_dto(org, role=principal.memberships.get(org.id))


@router.get("/{org_id}/members")
async def list_members(org_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> list[dict]:
    org = await session.get(models.Organization, org_id)
    if org is None:
        raise ApiError(404, "not_found", "Organization not found")
    await authz_for_org(session, principal, org)
    rows = (
        await session.execute(
            select(models.OrganizationMember, models.User)
            .join(models.User, models.User.id == models.OrganizationMember.user_id)
            .where(models.OrganizationMember.organization_id == org_id)
        )
    ).all()
    return [{"id": str(m.id), "user": user_dto(u), "role": m.role, "joined_at": m.joined_at.isoformat()} for m, u in rows]


@router.post("/{org_id}/members", status_code=201)
async def add_member(org_id: uuid.UUID, body: AddMemberRequest, principal: PrincipalDep, session: SessionDep) -> dict:
    org = await session.get(models.Organization, org_id)
    if org is None:
        raise ApiError(404, "not_found", "Organization not found")
    if body.role not in ROLES:
        raise ApiError(422, "validation_error", f"Role must be one of {ROLES}")
    from nexus_core.security import AuthorizationService

    await AuthorizationService(session).require_org_role(principal, org.id, Role.ORG_ADMIN)
    user = (await session.scalars(select(models.User).where(models.User.email == body.email.lower()))).first()
    if user is None:
        if not body.create_account:
            raise ApiError(404, "not_found", "No user with that email — enable 'create account' or ask them to register first")
        from nexus_core.security import hash_password, validate_password_strength

        if not body.password:
            raise ApiError(422, "validation_error", "password is required to create the account")
        reason = validate_password_strength(body.password)
        if reason:
            raise ApiError(422, "validation_error", reason)
        user = models.User(
            email=body.email.lower(),
            password_hash=hash_password(body.password),
            full_name=body.full_name or body.email.split("@")[0].title(),
        )
        session.add(user)
        await session.flush()
    existing = (
        await session.scalars(
            select(models.OrganizationMember).where(
                models.OrganizationMember.organization_id == org_id,
                models.OrganizationMember.user_id == user.id,
            )
        )
    ).first()
    if existing:
        raise ApiError(409, "conflict", "User is already a member")
    member = models.OrganizationMember(organization_id=org_id, user_id=user.id, role=body.role)
    session.add(member)
    await session.commit()
    await nexus_audit_member_change(session, principal, "organization.member.added", org_id, user.id, body.role)
    return {"id": str(member.id), "user": user_dto(user), "role": member.role,
            "joined_at": member.joined_at.isoformat()}


class MemberProfileRequest(BaseModel):
    job_title: str | None = Field(default=None, max_length=120)
    responsibilities: str | None = Field(default=None, max_length=2000)


@router.patch("/{org_id}/members/{user_id}/profile")
async def update_member_profile(org_id: uuid.UUID, user_id: uuid.UUID, body: MemberProfileRequest,
                                principal: PrincipalDep, session: SessionDep) -> dict:
    """Edit a member's role context (job title + responsibilities) — used by
    role-aware RAG (intent detection, query expansion, answer tailoring).
    Org admins only; changes are dense and admin-controlled by design."""
    from nexus_core.security import AuthorizationService

    await AuthorizationService(session).require_org_role(principal, org_id, Role.ORG_ADMIN)
    member = (
        await session.scalars(
            select(models.OrganizationMember).where(
                models.OrganizationMember.organization_id == org_id,
                models.OrganizationMember.user_id == user_id,
            )
        )
    ).first()
    if member is None:
        raise ApiError(404, "not_found", "Member not found")
    if body.job_title is not None:
        member.job_title = body.job_title.strip()[:120] or None
    if body.responsibilities is not None:
        member.responsibilities = body.responsibilities.strip()[:2000] or None
    await session.commit()
    await session.refresh(member)
    from nexus_core.services.audit import audit

    await audit(session, "organization.member.profile_updated", tenant_id=org_id,
                actor_id=principal.user_id, actor_email=principal.email,
                resource_type="organization_member", resource_id=str(user_id))
    return {"user_id": str(user_id), "organization_id": str(org_id),
            "job_title": member.job_title, "responsibilities": member.responsibilities}


@router.patch("/{org_id}/members/{user_id}")
async def update_member(org_id: uuid.UUID, user_id: uuid.UUID, body: UpdateMemberRequest,
                        principal: PrincipalDep, session: SessionDep) -> dict:
    if body.role not in ROLES:
        raise ApiError(422, "validation_error", f"Role must be one of {ROLES}")
    from nexus_core.security import AuthorizationService

    await AuthorizationService(session).require_org_role(principal, org_id, Role.ORG_ADMIN)
    member = (
        await session.scalars(
            select(models.OrganizationMember).where(
                models.OrganizationMember.organization_id == org_id,
                models.OrganizationMember.user_id == user_id,
            )
        )
    ).first()
    if member is None:
        raise ApiError(404, "not_found", "Member not found")
    member.role = body.role
    await session.commit()
    await nexus_audit_member_change(session, principal, "organization.member.updated", org_id, user_id, body.role)
    return {"id": str(member.id), "role": member.role}


@router.delete("/{org_id}/members/{user_id}", status_code=204)
async def remove_member(org_id: uuid.UUID, user_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> None:
    from nexus_core.security import AuthorizationService

    await AuthorizationService(session).require_org_role(principal, org_id, Role.ORG_ADMIN)
    member = (
        await session.scalars(
            select(models.OrganizationMember).where(
                models.OrganizationMember.organization_id == org_id,
                models.OrganizationMember.user_id == user_id,
            )
        )
    ).first()
    if member is None:
        raise ApiError(404, "not_found", "Member not found")
    if member.role == Role.ORG_ADMIN:
        admins = (
            await session.scalars(
                select(models.OrganizationMember).where(
                    models.OrganizationMember.organization_id == org_id,
                    models.OrganizationMember.role == Role.ORG_ADMIN,
                )
            )
        ).all()
        if len(admins) <= 1:
            raise ApiError(409, "conflict", "Cannot remove the last org admin")
    await session.delete(member)
    await session.commit()
    await nexus_audit_member_change(session, principal, "organization.member.removed", org_id, user_id, None)


def nexus_audit_member_change(session, principal, action, org_id, target_user_id, role):
    from nexus_core.services.audit import audit

    return audit(session, action, tenant_id=org_id, actor_id=principal.user_id, actor_email=principal.email,
                 resource_type="organization_member", resource_id=str(target_user_id),
                 metadata={"role": role})
