"""Security primitives: passwords, JWT user tokens, capability tokens."""

import time
import uuid

import pytest

from nexus_core.security import (
    TokenError,
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    hash_refresh_token,
    mint_capability_token,
    validate_password_strength,
    verify_capability_token,
    verify_password,
)


def test_password_roundtrip():
    hashed = hash_password("S3cret-passphrase")
    assert verify_password("S3cret-passphrase", hashed)
    assert not verify_password("wrong", hashed)


def test_password_strength():
    assert validate_password_strength("short") is not None
    assert validate_password_strength("nodigitshere") is not None
    assert validate_password_strength("12345678") is not None  # digits only
    assert validate_password_strength("goodpass123") is None


def test_access_token_roundtrip():
    user_id = uuid.uuid4()
    tenant_id = uuid.uuid4()
    token = create_access_token(user_id, tenant_id)
    payload = decode_token(token, expected_type="access")
    assert payload["sub"] == str(user_id)
    assert payload["tid"] == str(tenant_id)


def test_refresh_token_hashed():
    raw, digest, expires = create_refresh_token()
    assert hash_refresh_token(raw) == digest
    assert raw != digest
    assert expires.timestamp() > time.time()


def test_capability_token_scope():
    user_id, tenant_id = uuid.uuid4(), uuid.uuid4()
    kb_ids = [uuid.uuid4(), uuid.uuid4()]
    token = mint_capability_token(user_id, tenant_id, kb_ids, purpose="kb_search", ttl_seconds=60)
    payload = verify_capability_token(token, purpose="kb_search")
    assert set(payload["scope"]["kb_ids"]) == {str(k) for k in kb_ids}
    with pytest.raises(TokenError):
        verify_capability_token(token, purpose="other")


def test_capability_token_expiry():
    user_id, tenant_id = uuid.uuid4(), uuid.uuid4()
    token = mint_capability_token(user_id, tenant_id, [uuid.uuid4()], ttl_seconds=-1)
    with pytest.raises(TokenError):
        verify_capability_token(token)


def test_user_token_rejects_refresh_type():
    user_id = uuid.uuid4()
    token = create_access_token(user_id)
    with pytest.raises(TokenError):
        decode_token(token, expected_type="refresh")
