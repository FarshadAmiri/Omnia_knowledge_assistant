"""Password hashing (bcrypt) with constant-time verification."""

from __future__ import annotations

import bcrypt


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except ValueError:
        return False


def validate_password_strength(password: str) -> str | None:
    """Returns a rejection reason or None if acceptable."""
    if len(password) < 8:
        return "Password must be at least 8 characters long"
    if not any(c.isdigit() for c in password) or not any(c.isalpha() for c in password):
        return "Password must contain both letters and digits"
    return None
