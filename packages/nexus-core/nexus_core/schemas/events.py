"""Versioned WebSocket event protocol types (shared by API gateway and agent worker)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field


class EventEnvelope(BaseModel):
    """Canonical wire format for execution events."""

    v: int = 1
    type: str
    execution_id: str
    seq: int
    ts: str = Field(default_factory=lambda: datetime.now(UTC).isoformat())
    data: dict[str, Any] = Field(default_factory=dict)


EventType = Literal[
    "execution.started",
    "execution.status",
    "agent.status",
    "query.classified",
    "plan.created",
    "retrieval.started",
    "retrieval.completed",
    "tool.started",
    "tool.completed",
    "crew.started",
    "crew.progress",
    "crew.completed",
    "evidence.evaluated",
    "cache.checked",
    "clarification.requested",
    "clarification.answered",
    "clarification.skipped",
    "usage.updated",
    "response.started",
    "response.token",
    "response.completed",
    "citations.resolved",
    "execution.completed",
    "execution.failed",
    "execution.cancelled",
    "execution.waiting_input",
    "error",
]

TERMINAL_EVENTS = {"execution.completed", "execution.failed", "execution.cancelled"}


def make_event(event_type: str, execution_id: str, seq: int, data: dict[str, Any] | None = None) -> EventEnvelope:
    return EventEnvelope(type=event_type, execution_id=execution_id, seq=seq, data=data or {})
