"""Authorization engine tests — the security-critical tenant-isolation matrix.

Verifies the core invariant: users can only see/act on knowledge bases their
org membership, ownership, visibility, or explicit grants entitle them to —
regardless of what IDs they request.
"""

from __future__ import annotations

import uuid

import pytest
import pytest_asyncio

from nexus_core.db import models
from nexus_core.security import AuthorizationError, AuthorizationService, Principal


@pytest_asyncio.fixture
async def world(session):
    """Two tenants with users in different roles and KBs of each visibility."""
    tenant_a = models.Organization(name="Tenant A", slug="tenant-a", type="organization")
    tenant_b = models.Organization(name="Tenant B", slug="tenant-b", type="organization")
    session.add_all([tenant_a, tenant_b])
    await session.flush()

    users = {name: models.User(email=f"{name}@t.io", password_hash="x", full_name=name)
             for name in ("admin_a", "member_a", "outsider", "admin_b")}
    session.add_all(users.values())
    await session.flush()

    session.add(models.OrganizationMember(organization_id=tenant_a.id, user_id=users["admin_a"].id, role="org_admin"))
    session.add(models.OrganizationMember(organization_id=tenant_a.id, user_id=users["member_a"].id, role="member"))
    session.add(models.OrganizationMember(organization_id=tenant_b.id, user_id=users["admin_b"].id, role="org_admin"))

    kb_org = models.KnowledgeBase(tenant_id=tenant_a.id, name="org-kb", owner_id=users["admin_a"].id,
                                  visibility="organization")
    kb_private = models.KnowledgeBase(tenant_id=tenant_a.id, name="private-kb", owner_id=users["admin_a"].id,
                                      visibility="private")
    kb_tenant_b = models.KnowledgeBase(tenant_id=tenant_b.id, name="b-kb", owner_id=users["admin_b"].id,
                                       visibility="organization")
    session.add_all([kb_org, kb_private, kb_tenant_b])
    await session.flush()
    await session.commit()

    return {
        "session": session, "tenant_a": tenant_a, "tenant_b": tenant_b,
        "users": users, "kb_org": kb_org, "kb_private": kb_private, "kb_tenant_b": kb_tenant_b,
    }


def _principal(world, name) -> Principal:  # kept minimal; see _mk_principal for DB-backed version
    users = world["users"]
    return Principal(user_id=users[name].id, email=users[name].email, is_platform_admin=False)


@pytest.mark.asyncio
async def test_member_reads_org_kb_not_private(world):
    session = world["session"]
    principal = await _mk_principal(session, world, "member_a")
    authz = AuthorizationService(session)
    granted = await authz.authorized_knowledge_bases(principal, world["tenant_a"].id, "read")
    assert world["kb_org"].id in granted
    assert world["kb_private"].id not in granted


@pytest.mark.asyncio
async def test_admin_sees_all_tenant_kbs(world):
    session = world["session"]
    principal = await _mk_principal(session, world, "admin_a")
    authz = AuthorizationService(session)
    granted = await authz.authorized_knowledge_bases(principal, world["tenant_a"].id, "read")
    assert world["kb_org"].id in granted and world["kb_private"].id in granted


@pytest.mark.asyncio
async def test_cross_tenant_access_denied(world):
    """THE critical security test: tenant A's admin cannot touch tenant B's KB."""
    session = world["session"]
    principal = await _mk_principal(session, world, "admin_a")
    authz = AuthorizationService(session)
    granted = await authz.authorized_knowledge_bases(principal, world["tenant_a"].id, "read")
    assert world["kb_tenant_b"].id not in granted
    with pytest.raises(AuthorizationError):
        await authz.assert_kb_access(principal, world["kb_tenant_b"], "read")


@pytest.mark.asyncio
async def test_non_member_denied(world):
    session = world["session"]
    principal = await _mk_principal(session, world, "outsider")
    authz = AuthorizationService(session)
    with pytest.raises(AuthorizationError):
        await authz.authorized_knowledge_bases(principal, world["tenant_a"].id, "read")


@pytest.mark.asyncio
async def test_member_cannot_upload_to_org_kb(world):
    session = world["session"]
    principal = await _mk_principal(session, world, "member_a")
    authz = AuthorizationService(session)
    granted = await authz.authorized_knowledge_bases(principal, world["tenant_a"].id, "upload")
    assert world["kb_org"].id not in granted
    with pytest.raises(AuthorizationError):
        await authz.assert_kb_access(principal, world["kb_org"], "upload")


@pytest.mark.asyncio
async def test_explicit_grant_elevates_permissions(world):
    session = world["session"]
    principal = await _mk_principal(session, world, "member_a")
    session.add(models.ResourcePermission(
        resource_type="knowledge_base", resource_id=world["kb_org"].id,
        principal_type="user", principal_id=principal.user_id, permission="upload"))
    await session.commit()
    authz = AuthorizationService(session)
    granted = await authz.authorized_knowledge_bases(principal, world["tenant_a"].id, "upload")
    assert world["kb_org"].id in granted


@pytest.mark.asyncio
async def test_team_grant_elevates_permissions(world):
    session = world["session"]
    member = await _mk_principal(session, world, "member_a")
    team = models.Team(organization_id=world["tenant_a"].id, name="ops")
    session.add(team)
    await session.flush()
    session.add(models.TeamMember(team_id=team.id, user_id=member.user_id))
    session.add(models.ResourcePermission(
        resource_type="knowledge_base", resource_id=world["kb_private"].id,
        principal_type="team", principal_id=team.id, permission="read"))
    await session.commit()
    authz = AuthorizationService(session)
    granted = await authz.authorized_knowledge_bases(member, world["tenant_a"].id, "read")
    assert world["kb_private"].id in granted


@pytest.mark.asyncio
async def test_platform_admin_bypass(world):
    session = world["session"]
    outsider = await _mk_principal(session, world, "outsider")
    outsider.is_platform_admin = True
    authz = AuthorizationService(session)
    granted = await authz.authorized_knowledge_bases(outsider, world["tenant_a"].id, "read")
    assert world["kb_org"].id in granted


# ---------------------------------------------------------------- helpers
async def _mk_principal(session, world, name) -> Principal:
    from sqlalchemy import select

    users = world["users"]
    rows = (await session.scalars(
        select(models.OrganizationMember).where(models.OrganizationMember.user_id == users[name].id))).all()
    return Principal(user_id=users[name].id, email=users[name].email,
                     is_platform_admin=False, memberships={m.organization_id: m.role for m in rows})
