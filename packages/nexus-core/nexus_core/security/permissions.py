"""Authorization engine — deterministic, Postgres-backed, LLM-independent.

Enforcement model
=================
* Roles (org membership) give baseline access.
* Resource permissions (grants to users/teams) give fine-grained access.
* Visibility gives read-scope within a tenant.
* Platform admins bypass tenant checks for administration.
* NOTHING here is decided by an LLM or by frontend input.

Every retrieval/upload/assistant call resolves the allowed resource set from
PostgreSQL and passes it downward; the Qdrant layer receives server-built
filters only.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus_core.db import models
from nexus_core.db.models import Permission, Role

ALL_PERMISSIONS: set[str] = {Permission.READ, Permission.UPLOAD, Permission.UPDATE, Permission.DELETE, Permission.MANAGE}


class AuthorizationError(Exception):
    """Raised when a principal attempts an action it is not allowed to perform."""

    def __init__(self, message: str = "Not authorized", code: str = "forbidden"):
        super().__init__(message)
        self.code = code


@dataclass
class Principal:
    user_id: uuid.UUID
    email: str = ""
    is_platform_admin: bool = False
    memberships: dict[uuid.UUID, str] = field(default_factory=dict)  # tenant_id -> role


def role_at_least(role: str, minimum: str) -> bool:
    order = [Role.MEMBER, Role.TEAM_MANAGER, Role.KB_MANAGER, Role.ORG_ADMIN, Role.PLATFORM_ADMIN]
    return order.index(role) >= order.index(minimum) if role in order and minimum in order else False


class AuthorizationService:
    """All authorization decisions. Pure application logic against the DB."""

    def __init__(self, session: AsyncSession):
        self.session = session

    # ------------------------------------------------------------------ orgs
    async def require_org_role(
        self, principal: Principal, tenant_id: uuid.UUID, minimum: str
    ) -> None:
        if principal.is_platform_admin:
            return
        role = principal.memberships.get(tenant_id)
        if role is None or not role_at_least(role, minimum):
            raise AuthorizationError("Organization role insufficient")

    async def assert_member(self, principal: Principal, tenant_id: uuid.UUID) -> str:
        """Returns the caller's role in the tenant; platform admins act as org_admin."""
        if principal.is_platform_admin:
            return Role.ORG_ADMIN
        role = principal.memberships.get(tenant_id)
        if role is None:
            raise AuthorizationError("Not a member of this organization")
        return role

    # ------------------------------------------------------- knowledge bases
    async def authorized_knowledge_bases(
        self, principal: Principal, tenant_id: uuid.UUID, action: str = Permission.READ
    ) -> dict[uuid.UUID, set[str]]:
        """Map of kb_id -> granted permission set for this principal in this tenant."""
        kbs = (
            await self.session.scalars(
                select(models.KnowledgeBase).where(models.KnowledgeBase.tenant_id == tenant_id)
            )
        ).all()
        result: dict[uuid.UUID, set[str]] = {}

        role = await self.assert_member(principal, tenant_id)
        is_org_admin = role in (Role.ORG_ADMIN,)

        # Baseline from roles + visibility
        for kb in kbs:
            perms: set[str] = set()
            if is_org_admin or kb.owner_id == principal.user_id:
                perms = set(ALL_PERMISSIONS)
            elif kb.visibility == "organization":
                perms = {Permission.READ}
            if perms:
                result[kb.id] = perms

        # Explicit grants (direct user grants + team grants via membership)
        team_ids = set(
            await self.session.scalars(
                select(models.TeamMember.team_id).where(models.TeamMember.user_id == principal.user_id)
            )
        )
        kb_ids = [kb.id for kb in kbs]
        if kb_ids:
            grants = (
                await self.session.scalars(
                    select(models.ResourcePermission).where(
                        models.ResourcePermission.resource_type == "knowledge_base",
                        models.ResourcePermission.resource_id.in_(kb_ids),
                        (
                            (models.ResourcePermission.principal_type == "user")
                            & (models.ResourcePermission.principal_id == principal.user_id)
                        )
                        | (
                            (models.ResourcePermission.principal_type == "team")
                            & (models.ResourcePermission.principal_id.in_(team_ids or {uuid.uuid4()}))
                        ),
                    )
                )
            ).all()
            for grant in grants:
                result.setdefault(grant.resource_id, set()).add(grant.permission)

        # Read implies nothing else; manager role in org grants upload on org KBs
        if role in (Role.ORG_ADMIN, Role.KB_MANAGER):
            for kb in kbs:
                if kb.visibility == "organization" or kb.owner_id == principal.user_id:
                    result.setdefault(kb.id, set()).update({Permission.READ, Permission.UPLOAD})

        return {
            kb_id: perms
            for kb_id, perms in result.items()
            if action in perms or (Permission.MANAGE in perms)
        }

    async def assert_kb_access(
        self, principal: Principal, kb: models.KnowledgeBase, action: str = Permission.READ
    ) -> set[str]:
        granted = await self.authorized_knowledge_bases(principal, kb.tenant_id, action)
        perms = granted.get(kb.id)
        if not perms or (action not in perms and Permission.MANAGE not in perms):
            raise AuthorizationError(f"No '{action}' permission on knowledge base")
        return perms

    # ------------------------------------------------------------ assistants
    async def authorized_assistant_ids(
        self, principal: Principal, tenant_id: uuid.UUID
    ) -> set[uuid.UUID]:
        role = await self.assert_member(principal, tenant_id)
        if role == Role.ORG_ADMIN:
            rows = await self.session.scalars(
                select(models.Assistant.id).where(models.Assistant.tenant_id == tenant_id)
            )
            return set(rows.all())
        rows = await self.session.scalars(
            select(models.Assistant.id).where(
                models.Assistant.tenant_id == tenant_id,
                (models.Assistant.owner_id == principal.user_id)
                | (models.Assistant.visibility == "organization"),
            )
        )
        return set(rows.all())

    async def assert_assistant_access(
        self, principal: Principal, assistant: models.Assistant, action: str = Permission.READ
    ) -> None:
        role = await self.assert_member(principal, assistant.tenant_id)
        if role == Role.ORG_ADMIN or assistant.owner_id == principal.user_id:
            return
        if action == Permission.READ and assistant.visibility == "organization":
            return
        if action != Permission.READ:
            raise AuthorizationError("No permission to modify this assistant")
        raise AuthorizationError("No access to this assistant")
