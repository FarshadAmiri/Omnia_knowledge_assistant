"""RabbitMQ: durable job dispatch for ingestion and agent executions.

Topology (declared idempotently by every publisher/consumer):
  exchange "nexus.jobs" (direct)
    routing key "ingest.document"  -> queue "ingestion.jobs"   (ingestion-worker)
    routing key "agent.execute"    -> queue "agent.jobs"       (agent-worker)
  queue "nexus.dlq" via exchange "nexus.dlx" for rejected/redelivered jobs.
"""

from __future__ import annotations

import json
from typing import Any, AsyncIterator, Awaitable, Callable

import aio_pika
from aio_pika import DeliveryMode, ExchangeType

from nexus_core.logging import get_logger

log = get_logger(__name__)

EXCHANGE_JOBS = "nexus.jobs"
EXCHANGE_DLX = "nexus.dlx"
QUEUE_INGESTION = "ingestion.jobs"
QUEUE_AGENT = "agent.jobs"
QUEUE_MAINTENANCE = "context.jobs"
RK_INGEST = "ingest.document"
RK_AGENT = "agent.execute"
RK_CONTEXT = "context.job"

_connection: aio_pika.abc.AbstractRobustConnection | None = None
_channel: aio_pika.abc.AbstractRobustChannel | None = None


async def connect(url: str) -> aio_pika.abc.AbstractRobustChannel:
    global _connection, _channel
    _connection = await aio_pika.connect_robust(url)
    _channel = await _connection.channel()
    await _channel.set_qos(prefetch_count=4)
    await declare_topology(_channel)
    return _channel


async def close() -> None:
    global _connection, _channel
    if _connection is not None:
        await _connection.close()
    _connection = None
    _channel = None


async def declare_topology(channel: aio_pika.abc.AbstractRobustChannel) -> None:
    jobs = await channel.declare_exchange(EXCHANGE_JOBS, ExchangeType.DIRECT, durable=True)
    dlx = await channel.declare_exchange(EXCHANGE_DLX, ExchangeType.DIRECT, durable=True)

    dlq = await channel.declare_queue("nexus.dlq", durable=True)
    await dlq.bind(dlx, routing_key="dead")

    ingestion_q = await channel.declare_queue(
        QUEUE_INGESTION,
        durable=True,
        arguments={
            "x-dead-letter-exchange": EXCHANGE_DLX,
            "x-dead-letter-routing-key": "dead",
            "x-message-ttl": 3600_000,
        },
    )
    await ingestion_q.bind(jobs, routing_key=RK_INGEST)

    agent_q = await channel.declare_queue(
        QUEUE_AGENT,
        durable=True,
        arguments={
            "x-dead-letter-exchange": EXCHANGE_DLX,
            "x-dead-letter-routing-key": "dead",
            "x-message-ttl": 3600_000,
        },
    )
    await agent_q.bind(jobs, routing_key=RK_AGENT)

    # Maintenance queue (context management): lower priority by design —
    # separate queue with prefetch=1 so user executions always win the worker.
    maintenance_q = await channel.declare_queue(
        QUEUE_MAINTENANCE,
        durable=True,
        arguments={
            "x-dead-letter-exchange": EXCHANGE_DLX,
            "x-dead-letter-routing-key": "dead",
            "x-message-ttl": 3600_000,
        },
    )
    await maintenance_q.bind(jobs, routing_key=RK_CONTEXT)


async def publish_job(routing_key: str, payload: dict[str, Any]) -> None:
    if _channel is None:
        raise RuntimeError("RabbitMQ not initialised — call connect() first")
    exchange = await _channel.get_exchange(EXCHANGE_JOBS)
    message = aio_pika.Message(
        body=json.dumps(payload, default=str).encode(),
        delivery_mode=DeliveryMode.PERSISTENT,
        content_type="application/json",
    )
    await exchange.publish(message, routing_key=routing_key)


async def consume(
    queue_name: str,
    handler: Callable[[dict[str, Any]], Awaitable[None]],
    max_retries: int = 3,
    prefetch: int = 4,
) -> None:
    """Consume with retry counting via header x-retry-count, then DLQ."""
    if _connection is None:
        raise RuntimeError("RabbitMQ not initialised — call connect() first")
    channel = await _connection.channel()
    await channel.set_qos(prefetch_count=prefetch)
    queue = await channel.get_queue(queue_name)

    async with queue.iterator() as queue_iter:
        async for incoming in queue_iter:
            async with incoming.process(requeue=False):
                headers = incoming.headers or {}
                retry_count = int(headers.get("x-retry-count", 0))
                try:
                    payload = json.loads(incoming.body)
                    await handler(payload)
                except Exception:
                    log.exception("job failed", extra={"queue": queue_name, "retries": retry_count})
                    if retry_count + 1 >= max_retries:
                        # dead-letter happens automatically on nack with requeue=False
                        await incoming.nack(requeue=False)
                    else:
                        await _republish_with_retry(incoming, queue_name, retry_count + 1)


async def _republish_with_retry(
    incoming: aio_pika.abc.AbstractIncomingMessage, queue_name: str, retry_count: int
) -> None:
    headers = dict(incoming.headers or {})
    headers["x-retry-count"] = retry_count
    message = aio_pika.Message(
        body=incoming.body,
        headers=headers,
        delivery_mode=DeliveryMode.PERSISTENT,
        content_type="application/json",
    )
    exchange = await _channel.get_exchange(EXCHANGE_JOBS)  # type: ignore[union-attr]
    rk = {"ingestion.jobs": RK_INGEST, "agent.jobs": RK_AGENT}.get(queue_name, RK_CONTEXT)
    await exchange.publish(message, routing_key=rk)
