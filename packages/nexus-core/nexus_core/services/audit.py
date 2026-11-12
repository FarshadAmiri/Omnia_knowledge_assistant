"""Audit logging for sensitive actions."""

from __future__ import annotations

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from nexus_core.db import models
from nexus_core.logging import get_logger

log = get_logger(__name__)


async def audit(
    session: AsyncSession,
    action: str,
    *,
    tenant_id: uuid.UUID | None = None,
    actor_id: uuid.UUID | None = None,
    actor_email: str | None = None,
    resource_type: str | None = None,
    resource_id: str | uuid.UUID | None = None,
    metadata: dict | None = None,
) -> None:
    """Record a sensitive action. Never raises into the caller's flow."""
    try:
        session.add(
            models.AuditLog(
                tenant_id=tenant_id,
                actor_id=actor_id,
                actor_email=actor_email,
                action=action,
                resource_type=resource_type,
                resource_id=str(resource_id) if resource_id else None,
                metadata_json=metadata or {},
            )
        )
        await session.commit()
    except Exception:
        log.exception("failed to write audit log", extra={"action": action})
