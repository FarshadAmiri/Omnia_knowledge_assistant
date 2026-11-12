"""API integration tests: auth flow, RBAC, tenant isolation over HTTP.

Runs against SQLite with dependency overrides (no external infra needed).
Critical path: a user of tenant A must never read tenant B's resources even
when supplying tenant B's IDs directly.
"""

from __future__ import annotations

import os

os.environ.setdefault("SECRET_KEY", "test-secret-key-for-ci-only-not-production")
os.environ.setdefault("INTERNAL_SECRET", "test-internal-secret")
os.environ.setdefault("RUST_SERVICE_ENABLED", "false")
os.environ.setdefault("ENABLE_METRICS", "false")

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from nexus_core.db import Base

import nexus_core.db.models  # noqa: F401 — register all tables on Base.metadata BEFORE create_all


@pytest_asyncio.fixture
async def app_client():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(engine, expire_on_commit=False)

    # Patch db session dependency before importing app (app reads env lazily)
    from nexus_core.db import session as db_session

    db_session._sessionmaker = maker  # noqa: SLF001 — test seam

    # Fake redis/rabbit/qdrant deps used by routes via lazy imports
    import nexus_core.clients.redis_client as redis_client

    class FakeRedis:
        def __init__(self):
            self.store = {}

        async def incr(self, key):
            self.store[key] = self.store.get(key, 0) + 1
            return self.store[key]

        async def expire(self, *a, **k):
            return True

        async def xadd(self, *a, **k):
            return b"1-1"

        async def xrange(self, *a, **k):
            return []

        async def xread(self, *a, **k):
            return []

        async def exists(self, key):
            return 0

        async def set(self, *a, **k):
            return True

        async def publish(self, *a, **k):
            return 1

        async def ping(self):
            return True

    fake_redis = FakeRedis()
    redis_client._client = fake_redis  # noqa: SLF001

    import nexus_core.clients.rabbitmq as mq

    async def fake_publish_job(rk, payload):
        return None

    mq.publish_job = fake_publish_job

    from app.main import app

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client
    await engine.dispose()


async def _register(client: AsyncClient, email: str) -> dict:
    response = await client.post("/api/v1/auth/register", json={
        "email": email, "password": "password123", "full_name": email.split("@")[0].title()})
    assert response.status_code == 201, response.text
    return response.json()


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.asyncio
async def test_register_login_me_flow(app_client):
    data = await _register(app_client, "user1@example.com")
    assert data["user"]["email"] == "user1@example.com"
    assert data["tokens"]["access_token"]
    assert data["user"]["is_platform_admin"] is False

    login = await app_client.post("/api/v1/auth/login", json={
        "email": "user1@example.com", "password": "password123"})
    assert login.status_code == 200

    me = await app_client.get("/api/v1/auth/me", headers=_auth(data["tokens"]["access_token"]))
    assert me.status_code == 200
    body = me.json()
    assert body["user"]["email"] == "user1@example.com"
    assert len(body["memberships"]) == 1
    assert body["memberships"][0]["role"] == "org_admin"  # personal workspace


@pytest.mark.asyncio
async def test_duplicate_email_conflict(app_client):
    await _register(app_client, "dup@example.com")
    response = await app_client.post("/api/v1/auth/register", json={
        "email": "dup@example.com", "password": "password123", "full_name": "Dup"})
    assert response.status_code == 409


@pytest.mark.asyncio
async def test_wrong_password_rejected(app_client):
    await _register(app_client, "pw@example.com")
    response = await app_client.post("/api/v1/auth/login", json={
        "email": "pw@example.com", "password": "wrongpass123"})
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_missing_token_unauthorized(app_client):
    response = await app_client.get("/api/v1/auth/me")
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_kb_create_and_isolation(app_client):
    """Users create KBs in their own org; another user requesting that KB id gets 404/403."""
    user_a = await _register(app_client, "iso-a@example.com")
    user_b = await _register(app_client, "iso-b@example.com")
    org_a = user_a["user"]  # membership created at register

    me_a = await app_client.get("/api/v1/auth/me", headers=_auth(user_a["tokens"]["access_token"]))
    org_id = me_a.json()["memberships"][0]["organization"]["id"]

    created = await app_client.post("/api/v1/knowledge-bases", headers=_auth(user_a["tokens"]["access_token"]),
                                    json={"organization_id": org_id, "name": "Private KB", "visibility": "private"})
    assert created.status_code == 201, created.text
    kb_id = created.json()["id"]

    # owner sees it
    mine = await app_client.get("/api/v1/knowledge-bases", headers=_auth(user_a["tokens"]["access_token"]))
    assert any(kb["id"] == kb_id for kb in mine.json())

    # other user (personal org) must not see or access it
    theirs = await app_client.get("/api/v1/knowledge-bases", headers=_auth(user_b["tokens"]["access_token"]))
    assert all(kb["id"] != kb_id for kb in theirs.json())
    forbidden = await app_client.get(f"/api/v1/knowledge-bases/{kb_id}",
                                     headers=_auth(user_b["tokens"]["access_token"]))
    assert forbidden.status_code in (403, 404)

    # search referencing the unauthorized KB must be denied
    search = await app_client.post("/api/v1/search", headers=_auth(user_b["tokens"]["access_token"]),
                                   json={"query": "test", "knowledge_base_ids": [kb_id], "mode": "dense"})
    assert search.status_code == 403


@pytest.mark.asyncio
async def test_org_creation_and_membership(app_client):
    user = await _register(app_client, "org-owner@example.com")
    headers = _auth(user["tokens"]["access_token"])

    org = await app_client.post("/api/v1/organizations", headers=headers,
                                json={"name": "Acme Corp"})
    assert org.status_code == 201
    org_id = org.json()["id"]

    member = await app_client.post(f"/api/v1/organizations/{org_id}/members", headers=headers,
                                   json={"email": "org-owner@example.com", "role": "member"})
    assert member.status_code == 409  # creator already member

    members = await app_client.get(f"/api/v1/organizations/{org_id}/members", headers=headers)
    assert members.status_code == 200
    assert any(m["role"] == "org_admin" for m in members.json())


@pytest.mark.asyncio
async def test_conversation_config_versioning(app_client):
    user = await _register(app_client, "cfg@example.com")
    headers = _auth(user["tokens"]["access_token"])
    me = await app_client.get("/api/v1/auth/me", headers=headers)
    org_id = me.json()["memberships"][0]["organization"]["id"]

    conv = await app_client.post("/api/v1/conversations", headers=headers,
                                 json={"title": "Test", "organization_id": org_id})
    assert conv.status_code == 201
    conv_id = conv.json()["id"]

    config = await app_client.get(f"/api/v1/conversations/{conv_id}/configuration", headers=headers)
    assert config.status_code == 200
    assert config.json()["version"] == 1

    updated = await app_client.put(f"/api/v1/conversations/{conv_id}/configuration", headers=headers,
                                   json={
                                       "retrieval": {"mode": "hybrid", "knowledge_base_ids": [], "top_k": 15,
                                                     "similarity_threshold": 0.1, "hybrid_alpha": 0.6,
                                                     "reranking_enabled": True, "final_top_k": 6},
                                       "agents": {}, "tools": {}, "generation": {}})
    assert updated.status_code == 200, updated.text
    assert updated.json()["version"] == 2

    # invalid config rejected by schema
    bad = await app_client.put(f"/api/v1/conversations/{conv_id}/configuration", headers=headers,
                               json={"retrieval": {"top_k": 10, "final_top_k": 20}})
    assert bad.status_code == 422


@pytest.mark.asyncio
async def test_execution_requires_conversation_ownership(app_client):
    owner = await _register(app_client, "exec-owner@example.com")
    other = await _register(app_client, "exec-other@example.com")
    me = await app_client.get("/api/v1/auth/me", headers=_auth(owner["tokens"]["access_token"]))
    org_id = me.json()["memberships"][0]["organization"]["id"]

    conv = await app_client.post("/api/v1/conversations", headers=_auth(owner["tokens"]["access_token"]),
                                 json={"organization_id": org_id})
    conv_id = conv.json()["id"]

    response = await app_client.post("/api/v1/executions", headers=_auth(other["tokens"]["access_token"]),
                                     json={"conversation_id": conv_id, "content": "sneaky"})
    assert response.status_code == 403
