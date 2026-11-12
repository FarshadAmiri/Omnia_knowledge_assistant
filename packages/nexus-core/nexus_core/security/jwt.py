"""JWT issuance/verification and short-lived internal capability tokens.

Two token families:
1. User tokens (access / refresh) for the public API.
2. Capability tokens signed with INTERNAL_SECRET, embedding an explicit,
   pre-authorized scope (e.g. knowledge base ids). These are minted by the
   agent-runtime *after* Postgres-backed authorization and verified by the MCP
   server — the MCP layer never decides what a user may access itself.
"""

from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt

from nexus_core.config import get_settings


class TokenError(Exception):
    pass


# ------------------------------------------------------------------ user tokens
def create_access_token(user_id: uuid.UUID, tenant_id: uuid.UUID | None = None, extra: dict[str, Any] | None = None) -> str:
    settings = get_settings()
    now = datetime.now(UTC)
    payload: dict[str, Any] = {
        "sub": str(user_id),
        "type": "access",
        "iat": now,
        "exp": now + timedelta(minutes=settings.access_token_expire_minutes),
        "jti": uuid.uuid4().hex,
    }
    if tenant_id is not None:
        payload["tid"] = str(tenant_id)
    if extra:
        payload.update(extra)
    return jwt.encode(payload, settings.secret_key, algorithm=settings.jwt_algorithm)


def create_refresh_token() -> tuple[str, str, datetime]:
    """Returns (raw_token, sha256_hash, expires_at). Only the hash is stored."""
    settings = get_settings()
    raw = secrets.token_urlsafe(48)
    digest = hashlib.sha256(raw.encode()).hexdigest()
    expires = datetime.now(UTC) + timedelta(days=settings.refresh_token_expire_days)
    return raw, digest, expires


def hash_refresh_token(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def decode_token(token: str, expected_type: str = "access") -> dict[str, Any]:
    settings = get_settings()
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=[settings.jwt_algorithm])
    except jwt.ExpiredSignatureError as exc:
        raise TokenError("Token expired") from exc
    except jwt.InvalidTokenError as exc:
        raise TokenError("Invalid token") from exc
    if payload.get("type") != expected_type:
        raise TokenError(f"Expected {expected_type} token")
    return payload


# ------------------------------------------------------------- capability tokens
def mint_capability_token(
    user_id: uuid.UUID,
    tenant_id: uuid.UUID,
    knowledge_base_ids: list[uuid.UUID],
    purpose: str = "kb_search",
    ttl_seconds: int = 300,
) -> str:
    """Short-lived token whose scope was already authorized against PostgreSQL."""
    settings = get_settings()
    now = datetime.now(UTC)
    payload = {
        "sub": str(user_id),
        "tid": str(tenant_id),
        "scope": {"kb_ids": [str(k) for k in knowledge_base_ids], "purpose": purpose},
        "type": "capability",
        "iat": now,
        "exp": now + timedelta(seconds=ttl_seconds),
        "jti": uuid.uuid4().hex,
    }
    return jwt.encode(payload, settings.internal_secret, algorithm="HS256")


def verify_capability_token(token: str, purpose: str = "kb_search") -> dict[str, Any]:
    settings = get_settings()
    try:
        payload = jwt.decode(token, settings.internal_secret, algorithms=["HS256"])
    except jwt.ExpiredSignatureError as exc:
        raise TokenError("Capability token expired") from exc
    except jwt.InvalidTokenError as exc:
        raise TokenError("Invalid capability token") from exc
    if payload.get("type") != "capability":
        raise TokenError("Expected capability token")
    scope = payload.get("scope") or {}
    if scope.get("purpose") != purpose:
        raise TokenError("Capability token purpose mismatch")
    return payload
