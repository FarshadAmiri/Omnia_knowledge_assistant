"""Teams: create/list/delete, membership."""

from __future__ import annotations

import uuid

from fastapi import APIRouter
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select

from nexus_core.db import models
from nexus_core.db.models import Role
from nexus_core.security import AuthorizationService
from nexus_core.services.audit import audit

from app.deps import ApiError, PrincipalDep, SessionDep
from app.serializers import team_dto, user_dto

router = APIRouter(tags=["teams"])


class CreateTeamRequest(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str | None = None


class AddTeamMemberRequest(BaseModel):
    email: EmailStr


@router.get("/organizations/{org_id}/teams")
async def list_teams(org_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> list[dict]:
    org = await session.get(models.Organization, org_id)
    if org is None:
        raise ApiError(404, "not_found", "Organization not found")
    await AuthorizationService(session).assert_member(principal, org_id)
    teams = (await session.scalars(select(models.Team).where(models.Team.organization_id == org_id))).all()
    result = []
    for team in teams:
        count = await session.scalar(select(func.count()).where(models.TeamMember.team_id == team.id))
        result.append(team_dto(team, member_count=count))
    return result


@router.post("/organizations/{org_id}/teams", status_code=201)
async def create_team(org_id: uuid.UUID, body: CreateTeamRequest, principal: PrincipalDep, session: SessionDep) -> dict:
    await AuthorizationService(session).require_org_role(principal, org_id, Role.TEAM_MANAGER)
    team = models.Team(organization_id=org_id, name=body.name, description=body.description)
    session.add(team)
    await session.commit()
    await audit(session, "team.created", tenant_id=org_id, actor_id=principal.user_id,
                actor_email=principal.email, resource_type="team", resource_id=team.id)
    return team_dto(team, member_count=0)


@router.delete("/teams/{team_id}", status_code=204)
async def delete_team(team_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> None:
    team = await session.get(models.Team, team_id)
    if team is None:
        raise ApiError(404, "not_found", "Team not found")
    await AuthorizationService(session).require_org_role(principal, team.organization_id, Role.TEAM_MANAGER)
    await session.delete(team)
    await session.commit()


@router.get("/teams/{team_id}/members")
async def list_team_members(team_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> list[dict]:
    team = await session.get(models.Team, team_id)
    if team is None:
        raise ApiError(404, "not_found", "Team not found")
    await AuthorizationService(session).assert_member(principal, team.organization_id)
    rows = (
        await session.execute(
            select(models.TeamMember, models.User)
            .join(models.User, models.User.id == models.TeamMember.user_id)
            .where(models.TeamMember.team_id == team_id)
        )
    ).all()
    return [{"id": str(m.id), "user": user_dto(u)} for m, u in rows]


@router.post("/teams/{team_id}/members", status_code=201)
async def add_team_member(team_id: uuid.UUID, body: AddTeamMemberRequest, principal: PrincipalDep, session: SessionDep) -> dict:
    team = await session.get(models.Team, team_id)
    if team is None:
        raise ApiError(404, "not_found", "Team not found")
    await AuthorizationService(session).require_org_role(principal, team.organization_id, Role.TEAM_MANAGER)
    user = (await session.scalars(select(models.User).where(models.User.email == body.email.lower()))).first()
    if user is None:
        raise ApiError(404, "not_found", "No user with that email")
    member = (await session.scalars(select(models.OrganizationMember).where(
        models.OrganizationMember.organization_id == team.organization_id,
        models.OrganizationMember.user_id == user.id))).first()
    if member is None:
        raise ApiError(409, "conflict", "User must be an organization member first")
    existing = (await session.scalars(select(models.TeamMember).where(
        models.TeamMember.team_id == team_id, models.TeamMember.user_id == user.id))).first()
    if existing:
        raise ApiError(409, "conflict", "User already in team")
    team_member = models.TeamMember(team_id=team_id, user_id=user.id)
    session.add(team_member)
    await session.commit()
    return {"id": str(team_member.id), "user": user_dto(user)}


@router.delete("/teams/{team_id}/members/{user_id}", status_code=204)
async def remove_team_member(team_id: uuid.UUID, user_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> None:
    team = await session.get(models.Team, team_id)
    if team is None:
        raise ApiError(404, "not_found", "Team not found")
    await AuthorizationService(session).require_org_role(principal, team.organization_id, Role.TEAM_MANAGER)
    member = (await session.scalars(select(models.TeamMember).where(
        models.TeamMember.team_id == team_id, models.TeamMember.user_id == user_id))).first()
    if member is None:
        raise ApiError(404, "not_found", "Member not in team")
    await session.delete(member)
    await session.commit()
