"""Context management: memory buffer + hierarchical summarization + memory extraction.

Design (production-light):
* **Memory buffer** — the last ``context_buffer_messages`` messages are kept
  verbatim in the prompt.
* **Hierarchical summarization** — when a conversation accumulates more than
  ``context_summarize_threshold`` messages beyond the last summary, a
  summarization job merges the older messages INTO the existing summary
  (summary-of-summary, one rolling row per conversation — no unbounded growth).
* **Memory extraction** — after a completed exchange, the LLM may extract up to
  ``memory_max_per_exchange`` durable facts, deduplicated per user. Users see,
  search, edit and delete their memories explicitly.
* **Prioritization** — summarization/extraction run on a dedicated RabbitMQ
  queue consumed with prefetch=1 in the same worker process, so user
  executions always win the event loop and the LLM first. Jobs are tiny
  (~300 output tokens) so the vLLM server is occupied only briefly.
"""

from __future__ import annotations

import json

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus_core.clients import llm_client
from nexus_core.config import get_settings
from nexus_core.db import models
from nexus_core.logging import get_logger

log = get_logger(__name__)

SUMMARY_SYSTEM = (
    "You maintain a compact rolling summary of a conversation between a user and a knowledge "
    "assistant. Merge the PREVIOUS SUMMARY (if any) with the NEW MESSAGES into one summary of at "
    "most 200 words. Keep durable facts, decisions, preferences, names, numbers and open questions. "
    "Drop chit-chat. Output only the summary text."
)

MEMORY_SYSTEM = (
    "Extract durable, useful facts about the USER from this exchange for long-term memory "
    "(preferences, projects, constraints, goals, recurring topics — NOT the assistant's answer "
    "content and NOT one-off chit-chat). Return strict JSON: "
    '{"memories": ["..."]} with at most {max_memories} items, each one short sentence. '
    "Return an empty list when there is nothing durable."
)


async def message_count_since_summary(session: AsyncSession, conversation_id) -> int:
    summary = (
        await session.scalars(
            select(models.ConversationSummary).where(models.ConversationSummary.conversation_id == conversation_id)
        )
    ).first()
    total = await session.scalar(
        select(func.count()).where(models.Message.conversation_id == conversation_id))
    summarized = summary.summarized_message_count if summary else 0
    return max(0, int(total or 0) - int(summarized or 0))


async def summarize_conversation(session: AsyncSession, conversation_id) -> bool:
    """Merge messages since the last summary into the rolling summary. Returns True on success."""
    settings = get_settings()
    conversation = await session.get(models.Conversation, conversation_id)
    if conversation is None or conversation.incognito:
        return False

    summary_row = (
        await session.scalars(
            select(models.ConversationSummary).where(models.ConversationSummary.conversation_id == conversation_id)
        )
    ).first()
    summarized_count = summary_row.summarized_message_count if summary_row else 0

    older = (
        await session.scalars(
            select(models.Message)
            .where(models.Message.conversation_id == conversation_id)
            .order_by(models.Message.created_at)
            .offset(summarized_count)
            .limit(settings.context_summarize_threshold + 8)
        )
    ).all()
    new_messages = [m for m in older if m.role in ("user", "assistant")]
    if not new_messages:
        return False

    transcript = "\n".join(f"{m.role}: {m.content[:600]}" for m in new_messages)[:6000]
    previous = summary_row.content if summary_row else "(none)"
    try:
        result = await llm_client.chat_completion(
            messages=[
                {"role": "system", "content": SUMMARY_SYSTEM},
                {"role": "user", "content":
                    f"Previous summary:\n{previous}\n\nNew messages:\n{transcript}"},
            ],
            temperature=0.2,
            max_tokens=settings.context_summary_max_tokens,
        )
    except Exception:
        log.exception("summarization failed", extra={"conversation_id": str(conversation_id)})
        return False

    content = result.content.strip() or (summary_row.content if summary_row else "")
    if not content:
        return False

    total = int(await session.scalar(
        select(func.count()).where(models.Message.conversation_id == conversation_id)) or 0)
    if summary_row is None:
        summary_row = models.ConversationSummary(conversation_id=conversation_id)
        session.add(summary_row)
    summary_row.content = content
    summary_row.summarized_message_count = total
    await session.commit()
    log.info("conversation summarized", extra={
        "conversation_id": str(conversation_id), "messages_covered": total})
    return True


async def extract_memories(session: AsyncSession, conversation_id) -> int:
    """Extract durable user facts from the latest exchange. Returns inserted count."""
    settings = get_settings()
    if not settings.memory_extraction_enabled:
        return 0
    conversation = await session.get(models.Conversation, conversation_id)
    if conversation is None or conversation.incognito:
        return 0

    recent = (
        await session.scalars(
            select(models.Message)
            .where(models.Message.conversation_id == conversation_id)
            .order_by(models.Message.created_at.desc())
            .limit(2)
        )
    ).all()
    recent = list(reversed(recent))
    if len(recent) < 2:
        return 0
    exchange = "\n".join(f"{m.role}: {m.content[:800]}" for m in recent)[:3000]

    try:
        result = await llm_client.chat_completion(
            messages=[
                {"role": "system", "content": MEMORY_SYSTEM.replace("{max_memories}", str(settings.memory_max_per_exchange))},
                {"role": "user", "content": exchange},
            ],
            temperature=0.1,
            max_tokens=250,
            response_format_json=True,
        )
        payload = json.loads(result.content)
        candidates = [str(m).strip()[:400] for m in (payload.get("memories") or []) if str(m).strip()]
    except Exception:
        log.warning("memory extraction failed", extra={"conversation_id": str(conversation_id)})
        return 0
    if not candidates:
        return 0

    existing = set(
        (await session.scalars(
            select(models.Memory.content).where(models.Memory.user_id == conversation.user_id)
        )).all()
    )
    inserted = 0
    for content in candidates[: settings.memory_max_per_exchange]:
        if content in existing:
            continue
        session.add(models.Memory(
            tenant_id=conversation.tenant_id,
            user_id=conversation.user_id,
            conversation_id=conversation.id,
            content=content,
            source="extracted",
        ))
        existing.add(content)
        inserted += 1
    if inserted:
        await session.commit()
        log.info("memories extracted", extra={"count": inserted})
    return inserted


async def build_context(session: AsyncSession, conversation: models.Conversation) -> tuple[str, list[dict]]:
    """Returns (context_summary, recent_messages) for prompt construction.

    Memory buffer: the newest ``context_buffer_messages`` exchanges verbatim.
    Hierarchical summary: everything older, folded into the rolling summary.
    """
    settings = get_settings()
    summary_row = (
        await session.scalars(
            select(models.ConversationSummary).where(models.ConversationSummary.conversation_id == conversation.id)
        )
    ).first()
    context_summary = summary_row.content if summary_row else ""

    recent_rows = (
        await session.scalars(
            select(models.Message)
            .where(models.Message.conversation_id == conversation.id)
            .order_by(models.Message.created_at.desc())
            .limit(settings.context_buffer_messages)
        )
    ).all()
    recent = [{"role": m.role, "content": m.content} for m in reversed(recent_rows)
              if m.role in ("user", "assistant")]
    return context_summary, recent


async def user_memories(session: AsyncSession, user_id, limit: int = 10) -> list[str]:
    rows = (
        await session.scalars(
            select(models.Memory.content)
            .where(models.Memory.user_id == user_id)
            .order_by(models.Memory.updated_at.desc())
            .limit(limit)
        )
    ).all()
    return list(rows)
