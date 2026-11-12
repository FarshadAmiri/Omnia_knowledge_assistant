"""LLM client for OpenAI-compatible endpoints (vLLM, etc.). Chat + streaming."""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any

from openai import AsyncOpenAI

from nexus_core.config import get_settings
from nexus_core.logging import get_logger

log = get_logger(__name__)

_client: AsyncOpenAI | None = None


def get_llm_client() -> AsyncOpenAI:
    global _client
    if _client is None:
        settings = get_settings()
        _client = AsyncOpenAI(
            base_url=settings.llm_base_url,
            api_key=settings.llm_api_key or "sk-no-key-required",
            timeout=settings.llm_timeout,
            max_retries=settings.llm_max_retries,
        )
    return _client


def _template_kwargs() -> dict[str, Any]:
    """Parse LLM_CHAT_TEMPLATE_KWARGS (JSON) for chat_template_kwargs extra body."""
    import json as _json

    raw = (get_settings().llm_chat_template_kwargs or "").strip()
    if not raw:
        return {}
    try:
        parsed = _json.loads(raw)
        return {"chat_template_kwargs": parsed} if isinstance(parsed, dict) else {}
    except Exception:
        return {}


@dataclass
class ChatResult:
    content: str
    prompt_tokens: int = 0
    completion_tokens: int = 0
    model: str = ""


async def chat_completion(
    messages: list[dict[str, Any]],
    model: str | None = None,
    temperature: float = 0.2,
    max_tokens: int | None = None,
    response_format_json: bool = False,
) -> ChatResult:
    settings = get_settings()
    kwargs: dict[str, Any] = {}
    if response_format_json:
        kwargs["response_format"] = {"type": "json_object"}
    template_kwargs = _template_kwargs()
    if template_kwargs:
        kwargs["extra_body"] = template_kwargs
    response = await get_llm_client().chat.completions.create(
        model=model or settings.llm_model,
        messages=messages,  # type: ignore[arg-type]
        temperature=temperature,
        max_tokens=max_tokens or settings.llm_max_output_tokens,
        **kwargs,
    )
    choice = response.choices[0]
    usage = response.usage
    return ChatResult(
        content=choice.message.content or "",
        prompt_tokens=getattr(usage, "prompt_tokens", 0) or 0,
        completion_tokens=getattr(usage, "completion_tokens", 0) or 0,
        model=response.model or settings.llm_model,
    )


async def stream_chat(
    messages: list[dict[str, Any]],
    model: str | None = None,
    temperature: float = 0.2,
    max_tokens: int | None = None,
    cancel_check: Any = None,
    usage_sink: dict[str, int] | None = None,
) -> AsyncIterator[str]:
    """Yield content deltas. `cancel_check` is an async callable -> bool (True = stop).
    If `usage_sink` (a mutable dict) is given, final token usage is written into it."""
    settings = get_settings()
    extra: dict[str, Any] = {}
    template_kwargs = _template_kwargs()
    if template_kwargs:
        extra["extra_body"] = template_kwargs
    stream = await get_llm_client().chat.completions.create(
        model=model or settings.llm_model,
        messages=messages,  # type: ignore[arg-type]
        temperature=temperature,
        max_tokens=max_tokens or settings.llm_max_output_tokens,
        stream=True,
        stream_options={"include_usage": True},
        **extra,
    )
    async for chunk in stream:
        if cancel_check is not None and await cancel_check():
            break
        usage = getattr(chunk, "usage", None)
        if usage is not None and usage_sink is not None:
            usage_sink["prompt_tokens"] = getattr(usage, "prompt_tokens", 0) or 0
            usage_sink["completion_tokens"] = getattr(usage, "completion_tokens", 0) or 0
            usage_sink["total_tokens"] = getattr(usage, "total_tokens", 0) or (
                usage_sink["prompt_tokens"] + usage_sink["completion_tokens"])
        if chunk.choices and chunk.choices[0].delta and chunk.choices[0].delta.content:
            yield chunk.choices[0].delta.content


async def model_health() -> bool:
    try:
        response = await get_llm_client().chat.completions.create(
            model=get_settings().llm_model,
            messages=[{"role": "user", "content": "ping"}],
            max_tokens=1,
        )
        _ = response
        return True
    except Exception:
        return False
