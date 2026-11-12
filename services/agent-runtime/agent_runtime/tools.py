"""MCP client bridge + tool execution layer.

Tools are executed through the NEXUS MCP server (streamable HTTP). The
agent-runtime mints a short-lived capability token embedding the *already
authorized* scope — the MCP server verifies it and never decides access
itself. Every call has a timeout and is recorded for the execution timeline.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from contextlib import AsyncExitStack

from nexus_core.config import get_settings
from nexus_core.logging import get_logger

log = get_logger(__name__)

TOOL_TIMEOUT_SECONDS = 30


async def mcp_call_tool(tool_name: str, arguments: dict, capability_token: str | None = None) -> dict:
    """Call an MCP tool on the NEXUS MCP server. Returns {ok, content, error}."""
    settings = get_settings()
    headers = {"Authorization": f"Bearer {capability_token}"} if capability_token else {}
    try:
        from mcp import ClientSession
        from mcp.client.streamable_http import streamablehttp_client

        async with AsyncExitStack() as stack:
            read_write = await stack.enter_async_context(
                streamablehttp_client(settings.mcp_server_url, headers=headers)
            )
            read, write, _ = read_write[0], read_write[1], read_write[2] if len(read_write) > 2 else None
            session = await stack.enter_async_context(ClientSession(read, write))
            await session.initialize()
            result = await asyncio.wait_for(session.call_tool(tool_name, arguments), timeout=TOOL_TIMEOUT_SECONDS)
            text_parts = []
            for item in (result.content or []):
                if hasattr(item, "text"):
                    text_parts.append(item.text)
            content = "\n".join(text_parts) if text_parts else json.dumps({"result": "empty"}, default=str)
            return {"ok": not getattr(result, "isError", False), "content": content[:20000], "error": None}
    except asyncio.TimeoutError:
        return {"ok": False, "content": "", "error": f"{tool_name} timed out after {TOOL_TIMEOUT_SECONDS}s"}
    except Exception as exc:
        log.warning("mcp tool call failed", extra={"tool": tool_name, "error": str(exc)})
        return {"ok": False, "content": "", "error": str(exc)[:300]}


async def mcp_list_tools() -> list[dict]:
    settings = get_settings()
    try:
        from mcp import ClientSession
        from mcp.client.streamable_http import streamablehttp_client

        async with AsyncExitStack() as stack:
            read_write = await stack.enter_async_context(streamablehttp_client(settings.mcp_server_url))
            read, write = read_write[0], read_write[1]
            session = await stack.enter_async_context(ClientSession(read, write))
            await session.initialize()
            listing = await session.list_tools()
            return [{"name": t.name, "description": t.description} for t in listing.tools]
    except Exception:
        return []


# ------------------------------------------------------------- tool registry (config flags)
TOOL_FLAG_MAP = {
    "web_search": "web_search_enabled",
    "web_fetch": "web_fetch_enabled",
    "calculator": "calculator_enabled",
    "datetime_now": "datetime_enabled",
    "spreadsheet_analysis": "spreadsheet_enabled",
}


def enabled_tool_names(config: dict) -> list[str]:
    tools_cfg = (config or {}).get("tools", {})
    return [name for name, flag in TOOL_FLAG_MAP.items() if tools_cfg.get(flag)]


def tool_arguments_for(tool_name: str, query: str, plan_query: str | None) -> dict:
    if tool_name == "calculator":
        return {"expression": plan_query or query}
    if tool_name == "datetime_now":
        return {"operation": "now"}
    if tool_name == "web_search":
        return {"query": plan_query or query, "max_results": 5}
    if tool_name == "web_fetch":
        return {"url": (plan_query or "").strip()}
    if tool_name == "spreadsheet_analysis":
        return {"question": plan_query or query}
    return {}


def summarize_tool_result(tool_name: str, result: dict) -> str:
    content = result.get("content", "")
    if result.get("ok"):
        preview = content[:400].replace("\n", " ")
        return f"{tool_name}: {preview}"
    return f"{tool_name} failed: {result.get('error', 'unknown error')}"


def new_tool_call_id() -> str:
    return uuid.uuid4().hex[:12]
