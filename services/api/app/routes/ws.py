"""WebSocket gateway: /ws/executions/{execution_id}

Auth via ?token=, replay via ?last_seq=N (Postgres is authoritative, Redis
stream is the live tail), dedupe by seq, terminal event closes the socket.
The underlying execution is NEVER tied to this socket's lifetime.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy import select

from nexus_core.clients.redis_client import ExecutionEventStream, get_redis
from nexus_core.db import models
from nexus_core.db.models import ExecutionStatus
from nexus_core.db.session import get_sessionmaker
from nexus_core.logging import get_logger
from nexus_core.schemas.events import TERMINAL_EVENTS

from app.deps import ws_principal

log = get_logger(__name__)
router = APIRouter()

_TERMINAL_BY_STATUS = {
    ExecutionStatus.COMPLETED: "execution.completed",
    ExecutionStatus.FAILED: "execution.failed",
    ExecutionStatus.CANCELLED: "execution.cancelled",
}


@router.websocket("/ws/executions/{execution_id}")
async def execution_socket(websocket: WebSocket, execution_id: str):
    await websocket.accept()
    last_seq = int(websocket.query_params.get("last_seq", "0") or 0)

    sessionmaker = get_sessionmaker()
    try:
        execution_uuid = uuid.UUID(execution_id)
    except ValueError:
        await websocket.close(code=4404)
        return

    async with sessionmaker() as session:
        principal = await ws_principal(session, websocket)
        if principal is None:
            return
        execution = await session.get(models.Execution, execution_uuid)
        authorized = False
        if execution is not None:
            conversation = await session.get(models.Conversation, execution.conversation_id)
            authorized = conversation is not None and (
                conversation.user_id == principal.user_id or principal.is_platform_admin
            )
        if not authorized:
            await websocket.close(code=4404)
            return
        execution_uuid_str = str(execution.id)

    stream = ExecutionEventStream(get_redis())
    sent_seqs: set[int] = set()
    terminal_seen = False

    async def send_event(event: dict) -> None:
        nonlocal terminal_seen
        seq = int(event.get("seq", 0))
        if seq in sent_seqs:
            return
        sent_seqs.add(seq)
        if event.get("type") in TERMINAL_EVENTS:
            terminal_seen = True
        await websocket.send_text(json.dumps(event, ensure_ascii=False, default=str))

    # ---- 1. Replay persisted events (authoritative) --------------------------
    async with sessionmaker() as session:
        rows = (
            await session.scalars(
                select(models.ExecutionEvent)
                .where(models.ExecutionEvent.execution_id == execution_uuid,
                       models.ExecutionEvent.sequence_number > last_seq)
                .order_by(models.ExecutionEvent.sequence_number)
            )
        ).all()
        for row in rows:
            await send_event({
                "v": 1, "type": row.event_type, "execution_id": execution_uuid_str,
                "seq": row.sequence_number, "ts": row.created_at.isoformat(), "data": row.payload or {},
            })
        execution = await session.get(models.Execution, execution_uuid)

    # If the execution already reached a terminal state without a persisted
    # terminal event reaching us, synthesize one so the client closes cleanly.
    if not terminal_seen and execution and execution.status in _TERMINAL_BY_STATUS:
        await send_event({
            "v": 1, "type": _TERMINAL_BY_STATUS[execution.status], "execution_id": execution_uuid_str,
            "seq": (max(sent_seqs) + 1) if sent_seqs else last_seq + 1, "ts": datetime.now(UTC).isoformat(),
            "data": {"snapshot": True},
        })

    if terminal_seen:
        await websocket.close()
        return

    # ---- 2. Live tail from the Redis stream ----------------------------------
    stream_key = ExecutionEventStream.key(execution_uuid_str)
    last_id = "0-0"
    reader_task: asyncio.Task | None = None

    async def reader_loop() -> None:
        nonlocal last_id
        while True:
            try:
                entries = await get_redis().xread({stream_key: last_id}, block=15000, count=100)
                if not entries:
                    continue
                for _key, messages in entries:
                    for message_id, fields in messages:
                        last_id = message_id
                        try:
                            event = json.loads(fields.get("event", "{}"))
                            await send_event(event)
                        except Exception:
                            log.exception("bad event payload in stream")
            except asyncio.CancelledError:
                raise
            except Exception:
                await asyncio.sleep(0.5)

    reader_task = asyncio.create_task(reader_loop())

    async def cancel_watcher() -> None:
        """Detect server-side terminal state (e.g. cancel via REST) and close."""
        while not terminal_seen:
            await asyncio.sleep(2)
            async with sessionmaker() as session:
                execution = await session.get(models.Execution, execution_uuid)
                if execution and execution.status in _TERMINAL_BY_STATUS and not terminal_seen:
                    await send_event({
                        "v": 1, "type": _TERMINAL_BY_STATUS[execution.status], "execution_id": execution_uuid_str,
                        "seq": (max(sent_seqs) + 1) if sent_seqs else 1,
                        "ts": datetime.now(UTC).isoformat(), "data": {"snapshot": True},
                    })
                    return

    watcher_task = asyncio.create_task(cancel_watcher())

    try:
        while not terminal_seen:
            raw = await websocket.receive_text()
            try:
                message = json.loads(raw)
            except json.JSONDecodeError:
                continue
            mtype = message.get("type")
            if mtype == "ping":
                await websocket.send_text(json.dumps({"type": "pong", "ts": datetime.now(UTC).isoformat()}))
            elif mtype == "cancel":
                try:
                    await stream.signal_cancel(execution_uuid_str)
                except Exception:
                    pass
    except WebSocketDisconnect:
        pass
    finally:
        reader_task.cancel()
        watcher_task.cancel()
        for task in (reader_task, watcher_task):
            try:
                await task
            except (asyncio.CancelledError, Exception):
                pass
