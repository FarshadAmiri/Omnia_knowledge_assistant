"""Knowledge bases: CRUD + resource-level permission grants."""

from __future__ import annotations

import uuid

from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from nexus_core.db import models
from nexus_core.db.models import Permission
from nexus_core.schemas.common import ChunkingConfig, DEFAULT_CHUNKING
from nexus_core.security import AuthorizationService
from nexus_core.services.audit import audit

from app.deps import ApiError, AuthzDep, PrincipalDep, SessionDep
from app.serializers import kb_dto

router = APIRouter(prefix="/knowledge-bases", tags=["knowledge-bases"])


class CreateKBRequest(BaseModel):
    organization_id: str
    name: str = Field(min_length=1, max_length=200)
    description: str | None = None
    visibility: str = "private"
    chunking: ChunkingConfig | None = None


class UpdateKBRequest(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    description: str | None = None


class GrantRequest(BaseModel):
    principal_type: str  # user | team
    principal_id: str
    permission: str


async def _kb_stats(session, kb_ids: list) -> tuple[dict, dict]:
    doc_counts: dict = {}
    chunk_counts: dict = {}
    if kb_ids:
        rows = (
            await session.execute(
                select(models.Document.knowledge_base_id, func.count())
                .where(models.Document.knowledge_base_id.in_(kb_ids))
                .group_by(models.Document.knowledge_base_id)
            )
        ).all()
        doc_counts = {kb: c for kb, c in rows}
        rows = (
            await session.execute(
                select(models.DocumentChunk.document_id, func.count())
                .where(models.DocumentChunk.document_id.in_(
                    select(models.Document.id).where(models.Document.knowledge_base_id.in_(kb_ids))
                ))
                .group_by(models.DocumentChunk.document_id)
            )
        ).all()
        chunk_by_doc = {doc: c for doc, c in rows}
        doc_kb_rows = (
            await session.execute(
                select(models.Document.knowledge_base_id, models.Document.id).where(
                    models.Document.knowledge_base_id.in_(kb_ids))
            )
        ).all()
        for kb_id, doc_id in doc_kb_rows:
            chunk_counts[kb_id] = chunk_counts.get(kb_id, 0) + chunk_by_doc.get(doc_id, 0)
    return doc_counts, chunk_counts


@router.get("")
async def list_knowledge_bases(principal: PrincipalDep, session: SessionDep, authz: AuthzDep,
                               organization_id: str | None = None) -> list[dict]:
    if organization_id:
        tenant_id = uuid.UUID(organization_id)
    else:
        if not principal.memberships:
            return []
        tenant_id = next(iter(principal.memberships))
    granted = await authz.authorized_knowledge_bases(principal, tenant_id, Permission.READ)
    kbs = (await session.scalars(select(models.KnowledgeBase).where(models.KnowledgeBase.id.in_(granted or [uuid.uuid4()])))).all()
    doc_counts, chunk_counts = await _kb_stats(session, list(granted))
    return [
        kb_dto(kb, doc_counts.get(kb.id, 0), chunk_counts.get(kb.id, 0), sorted(perms))
        for kb, perms in [(kb, granted.get(kb.id, set())) for kb in kbs]
    ]


@router.post("", status_code=201)
async def create_knowledge_base(body: CreateKBRequest, principal: PrincipalDep, session: SessionDep,
                                authz: AuthzDep) -> dict:
    tenant_id = uuid.UUID(body.organization_id)
    role = await authz.assert_member(principal, tenant_id)
    if body.visibility not in ("private", "organization"):
        raise ApiError(422, "validation_error", "visibility must be private or organization")
    if body.visibility == "organization" and role not in ("org_admin", "kb_manager"):
        raise ApiError(403, "forbidden", "Only org admins and KB managers can create organization-wide KBs")

    kb = models.KnowledgeBase(
        tenant_id=tenant_id,
        name=body.name,
        description=body.description,
        owner_id=principal.user_id,
        visibility=body.visibility,
        chunking=(body.chunking or DEFAULT_CHUNKING).model_dump(mode="json"),
    )
    session.add(kb)
    await session.commit()
    await audit(session, "knowledge_base.created", tenant_id=tenant_id, actor_id=principal.user_id,
                actor_email=principal.email, resource_type="knowledge_base", resource_id=kb.id)
    return kb_dto(kb, 0, 0, ["read", "upload", "update", "delete", "manage"])


@router.get("/{kb_id}")
async def get_knowledge_base(kb_id: uuid.UUID, principal: PrincipalDep, session: SessionDep,
                             authz: AuthzDep) -> dict:
    kb = await session.get(models.KnowledgeBase, kb_id)
    if kb is None:
        raise ApiError(404, "not_found", "Knowledge base not found")
    perms = await authz.assert_kb_access(principal, kb, Permission.READ)
    doc_count = await session.scalar(
        select(func.count()).where(models.Document.knowledge_base_id == kb_id))
    chunk_count = await session.scalar(
        select(func.count())
        .select_from(models.DocumentChunk)
        .join(models.Document, models.Document.id == models.DocumentChunk.document_id)
        .where(models.Document.knowledge_base_id == kb_id))
    return kb_dto(kb, doc_count, chunk_count, sorted(perms))


@router.patch("/{kb_id}")
async def update_knowledge_base(kb_id: uuid.UUID, body: UpdateKBRequest, principal: PrincipalDep,
                                session: SessionDep, authz: AuthzDep) -> dict:
    kb = await session.get(models.KnowledgeBase, kb_id)
    if kb is None:
        raise ApiError(404, "not_found", "Knowledge base not found")
    await authz.assert_kb_access(principal, kb, Permission.UPDATE)
    if body.name is not None:
        kb.name = body.name
    if body.description is not None:
        kb.description = body.description
    await session.commit()
    await session.refresh(kb)  # reload server-generated updated_at
    return kb_dto(kb, 0, 0, ["update"])


@router.delete("/{kb_id}", status_code=204)
async def delete_knowledge_base(kb_id: uuid.UUID, principal: PrincipalDep, session: SessionDep,
                                authz: AuthzDep) -> None:
    kb = await session.get(models.KnowledgeBase, kb_id)
    if kb is None:
        raise ApiError(404, "not_found", "Knowledge base not found")
    await authz.assert_kb_access(principal, kb, Permission.DELETE)
    await session.delete(kb)
    await session.commit()
    # Best-effort vector cleanup (points for this KB inside its profile collection)
    if kb.embedding_profile_id:
        try:
            from qdrant_client import models as qm

            from nexus_core.clients import qdrant_client

            client = qdrant_client.get_qdrant()
            await client.delete(
                collection_name=qdrant_client.collection_name_for_profile(kb.embedding_profile_id),
                points_selector=qm.FilterSelector(
                    filter=qm.Filter(
                        must=[qm.FieldCondition(key="knowledge_base_id", match=qm.MatchValue(value=str(kb.id)))]
                    )
                ),
                wait=True,
            )
        except Exception:
            pass
    await audit(session, "knowledge_base.deleted", tenant_id=kb.tenant_id, actor_id=principal.user_id,
                actor_email=principal.email, resource_type="knowledge_base", resource_id=kb_id)


@router.get("/{kb_id}/permissions")
async def list_permissions(kb_id: uuid.UUID, principal: PrincipalDep, session: SessionDep,
                           authz: AuthzDep) -> list[dict]:
    kb = await session.get(models.KnowledgeBase, kb_id)
    if kb is None:
        raise ApiError(404, "not_found", "Knowledge base not found")
    await authz.assert_kb_access(principal, kb, Permission.MANAGE)
    grants = (await session.scalars(
        select(models.ResourcePermission).where(
            models.ResourcePermission.resource_type == "knowledge_base",
            models.ResourcePermission.resource_id == kb_id))).all()
    result = []
    for grant in grants:
        name = ""
        if grant.principal_type == "user":
            user = await session.get(models.User, grant.principal_id)
            name = user.full_name if user else ""
        else:
            team = await session.get(models.Team, grant.principal_id)
            name = team.name if team else ""
        result.append({
            "id": str(grant.id), "principal_type": grant.principal_type,
            "principal_id": str(grant.principal_id), "principal_name": name,
            "permission": grant.permission, "created_at": grant.created_at.isoformat(),
        })
    return result


@router.post("/{kb_id}/permissions", status_code=201)
async def grant_permission(kb_id: uuid.UUID, body: GrantRequest, principal: PrincipalDep,
                           session: SessionDep, authz: AuthzDep) -> dict:
    kb = await session.get(models.KnowledgeBase, kb_id)
    if kb is None:
        raise ApiError(404, "not_found", "Knowledge base not found")
    await authz.assert_kb_access(principal, kb, Permission.MANAGE)
    if body.principal_type not in ("user", "team"):
        raise ApiError(422, "validation_error", "principal_type must be user or team")
    if body.permission not in ("read", "upload", "update", "delete", "manage"):
        raise ApiError(422, "validation_error", "Invalid permission")
    principal_id = uuid.UUID(body.principal_id)
    if body.principal_type == "team":
        team = await session.get(models.Team, principal_id)
        if team is None or team.organization_id != kb.tenant_id:
            raise ApiError(404, "not_found", "Team not found in this organization")
    else:
        user = await session.get(models.User, principal_id)
        if user is None:
            raise ApiError(404, "not_found", "User not found")
    grant = models.ResourcePermission(
        resource_type="knowledge_base", resource_id=kb_id, principal_type=body.principal_type,
        principal_id=principal_id, permission=body.permission, granted_by=principal.user_id)
    session.add(grant)
    await session.commit()
    await audit(session, "knowledge_base.permission.granted", tenant_id=kb.tenant_id, actor_id=principal.user_id,
                actor_email=principal.email, resource_type="knowledge_base", resource_id=kb_id,
                metadata={"permission": body.permission, "principal": body.principal_id})
    return {"id": str(grant.id), "principal_type": grant.principal_type, "principal_id": str(grant.principal_id),
            "permission": grant.permission}


@router.delete("/{kb_id}/permissions/{grant_id}", status_code=204)
async def revoke_permission(kb_id: uuid.UUID, grant_id: uuid.UUID, principal: PrincipalDep,
                            session: SessionDep, authz: AuthzDep) -> None:
    kb = await session.get(models.KnowledgeBase, kb_id)
    if kb is None:
        raise ApiError(404, "not_found", "Knowledge base not found")
    await authz.assert_kb_access(principal, kb, Permission.MANAGE)
    grant = await session.get(models.ResourcePermission, grant_id)
    if grant is None or grant.resource_id != kb_id:
        raise ApiError(404, "not_found", "Grant not found")
    await session.delete(grant)
    await session.commit()
