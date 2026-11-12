"""NEXUS MCP tool server (FastMCP over streamable HTTP).

Tools: calculator, datetime, web_search, web_fetch, kb_search, spreadsheet_analysis.
kb_search + spreadsheet_analysis require a capability token whose scope lists
the *already authorized* knowledge bases.
"""

from __future__ import annotations

import ast
import asyncio
import io
import math
import operator
import re
import uuid
from datetime import UTC, datetime

from sqlalchemy import select

from mcp.server.fastmcp import FastMCP

from nexus_core.logging import get_logger, setup_logging
from nexus_core.security import AuthorizationError

from mcp_server.security import (
    SecurityViolation,
    require_capability,
    safe_fetch,
    scope_kb_ids,
)

log = get_logger(__name__)

# FastMCP auto-enables DNS-rebinding protection when its host setting is
# localhost — which rejects the container-network Host header (421). Binding
# host "0.0.0.0" disables that auto-protection; the MCP server sits on an
# internal Docker network and its sensitive tools require capability tokens.
mcp = FastMCP("nexus-mcp", host="0.0.0.0", port=8081)

# --------------------------------------------------------------------- calculator
_ALLOWED_OPS = {
    ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
    ast.Div: operator.truediv, ast.Pow: operator.pow, ast.Mod: operator.mod,
    ast.FloorDiv: operator.floordiv, ast.USub: operator.neg, ast.UAdd: operator.pos,
}
_ALLOWED_FUNCS = {"sqrt": math.sqrt, "abs": abs, "round": round, "min": min, "max": max,
                  "sum": sum, "log": math.log, "log10": math.log10, "exp": math.exp}
_ALLOWED_CONSTS = {"pi": math.pi, "e": math.e}


def _safe_eval(node):
    if isinstance(node, ast.Expression):
        return _safe_eval(node.body)
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return node.value
    if isinstance(node, ast.BinOp) and type(node.op) in _ALLOWED_OPS:
        return _ALLOWED_OPS[type(node.op)](_safe_eval(node.left), _safe_eval(node.right))
    if isinstance(node, ast.UnaryOp) and type(node.op) in _ALLOWED_OPS:
        return _ALLOWED_OPS[type(node.op)](_safe_eval(node.operand))
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in _ALLOWED_FUNCS:
        return _ALLOWED_FUNCS[node.func.id](*[_safe_eval(a) for a in node.args])
    if isinstance(node, ast.Name) and node.id in _ALLOWED_CONSTS:
        return _ALLOWED_CONSTS[node.id]
    raise SecurityViolation("Disallowed expression element")


@mcp.tool()
async def calculator(expression: str) -> str:
    """Safely evaluate a mathematical expression (arithmetic, sqrt, abs, round, min, max, sum, log, pi/e)."""
    try:
        tree = ast.parse(expression.strip(), mode="eval")
        result = _safe_eval(tree)
        return f"Result: {result}"
    except SecurityViolation as exc:
        return f"Error: {exc}"
    except ZeroDivisionError:
        return "Error: division by zero"
    except Exception:
        return "Error: could not parse expression"


@mcp.tool()
async def datetime_now(operation: str = "now", tz_offset_hours: float = 0.0) -> str:
    """Current date/time. operation: now | iso | timestamp."""
    now = datetime.now(UTC)
    from datetime import timedelta

    local = now + timedelta(hours=tz_offset_hours)
    if operation == "iso":
        return local.isoformat()
    if operation == "timestamp":
        return str(int(now.timestamp()))
    return f"UTC now: {now.strftime('%Y-%m-%d %H:%M:%S')} (offset {tz_offset_hours:+g}h -> {local.strftime('%Y-%m-%d %H:%M:%S')})"


# --------------------------------------------------------------------- web tools
@mcp.tool()
async def web_search(query: str, max_results: int = 5) -> str:
    """Search the public web. Uses Tavily when configured, otherwise DuckDuckGo HTML."""
    from nexus_core.config import get_settings

    settings = get_settings()
    max_results = max(1, min(max_results, 10))
    if settings.web_search_provider == "tavily" and settings.tavily_api_key:
        import httpx

        try:
            async with httpx.AsyncClient(timeout=20) as client:
                response = await client.post(
                    "https://api.tavily.com/search",
                    json={"api_key": settings.tavily_api_key, "query": query, "max_results": max_results},
                )
                response.raise_for_status()
                data = response.json()
            lines = []
            for item in data.get("results", [])[:max_results]:
                lines.append(f"- {item.get('title', '')}: {item.get('content', '')[:300]} ({item.get('url', '')})")
            return "\n".join(lines) or "No results."
        except Exception as exc:
            return f"Error: web search failed ({exc})"

    # DuckDuckGo HTML fallback
    import httpx

    try:
        from bs4 import BeautifulSoup

        async with httpx.AsyncClient(timeout=20, follow_redirects=True,
                                     headers={"User-Agent": "Mozilla/5.0 (compatible; NEXUS/1.0)"}) as client:
            response = await client.post("https://html.duckduckgo.com/html/", data={"q": query})
            response.raise_for_status()
        soup = BeautifulSoup(response.text, "html.parser")
        results = []
        for link in soup.select(".result")[:max_results]:
            title_el = link.select_one(".result__title")
            snippet_el = link.select_one(".result__snippet")
            url_el = link.select_one("a.result__a")
            if url_el:
                results.append(f"- {title_el.get_text(strip=True) if title_el else ''}: "
                               f"{snippet_el.get_text(strip=True)[:250] if snippet_el else ''} "
                               f"({url_el.get('href', '')})")
        return "\n".join(results) or "No results."
    except Exception as exc:
        return f"Error: web search failed ({exc})"


@mcp.tool()
async def web_fetch(url: str) -> str:
    """Fetch a public web page (SSRF-protected: private networks blocked, size-capped). Returns readable text."""
    try:
        raw, final_url = await safe_fetch(url)
    except SecurityViolation as exc:
        return f"Error: blocked ({exc})"
    except Exception as exc:
        return f"Error: fetch failed ({exc})"

    from bs4 import BeautifulSoup

    soup = BeautifulSoup(raw, "html.parser")
    for tag in soup(["script", "style", "noscript", "svg", "iframe"]):
        tag.decompose()
    text = re.sub(r"\n{3,}", "\n\n", soup.get_text(separator="\n")).strip()
    if not text:
        return "(page contained no readable text)"
    return f"Content from {final_url}:\n\n{text[:12000]}"


# --------------------------------------------------------------------- internal KB
@mcp.tool()
async def kb_search(query: str, top_k: int = 6) -> str:
    """Search the user's AUTHORIZED internal knowledge bases. Scope comes from the
    capability token — requesting other KBs is impossible."""
    try:
        payload = require_capability("kb_search")
    except SecurityViolation as exc:
        return f"Error: {exc}"
    allowed = scope_kb_ids(payload)
    if not allowed or not query.strip():
        return "No authorized knowledge bases in scope."

    from nexus_core.clients import embeddings_client, qdrant_client
    from nexus_core.config import get_settings
    from nexus_core.db import models
    from nexus_core.db.session import get_sessionmaker

    settings = get_settings()
    top_k = max(1, min(int(top_k), 12))
    try:
        query_vector = await embeddings_client.embed_query(query)
    except Exception as exc:
        return f"Error: query embedding failed ({exc})"

    # Resolve the default embedding profile (same collection the pipeline indexes into)
    profile_id = "default"
    try:
        sessionmaker = get_sessionmaker()
        async with sessionmaker() as session:
            profile = (
                await session.scalars(
                    select(models.EmbeddingProfile).where(models.EmbeddingProfile.is_default.is_(True))
                )
            ).first()
            if profile is not None:
                profile_id = profile.id
    except Exception as exc:
        log.warning("could not resolve default embedding profile", extra={"error": str(exc)})

    sparse = qdrant_client.build_sparse_map(query)
    tenant_id = str(payload.get("tid", ""))
    hits = await qdrant_client.search(
        profile_id=profile_id, tenant_id=tenant_id, kb_ids=allowed, mode="hybrid",
        query_vector=query_vector, query_sparse=sparse, top_k=top_k, hybrid_alpha=0.5)

    if not hits:
        return "No matching passages found."
    lines = []
    for chunk_id, score, chunk_payload in hits:
        filename = chunk_payload.get("document_filename", "")
        page = chunk_payload.get("page_number")
        loc = f"page {page}" if page else "section"
        content = (chunk_payload.get("content", "") or "")[:700]
        lines.append(f"[{filename} ({loc})] {content}")
    return "\n---\n".join(lines)


# --------------------------------------------------------------------- spreadsheet
@mcp.tool()
async def spreadsheet_analysis(document_id: str, question: str) -> str:
    """Answer a question about an uploaded CSV/XLSX document. The document's
    knowledge base must be inside the caller's authorized scope."""
    try:
        payload = require_capability("kb_search")
    except SecurityViolation as exc:
        return f"Error: {exc}"
    allowed = set(scope_kb_ids(payload))

    from sqlalchemy import select

    from nexus_core.db import models
    from nexus_core.db.session import get_sessionmaker

    try:
        document_uuid = uuid.UUID(document_id)
    except ValueError:
        return "Error: invalid document id"

    sessionmaker = get_sessionmaker()
    async with sessionmaker() as session:
        document = await session.get(models.Document, document_uuid)
        if document is None:
            return "Error: document not found"
        if str(document.knowledge_base_id) not in allowed:
            return "Error: document's knowledge base is not in the authorized scope"
        storage_key, mime = document.storage_key, document.mime_type

    from nexus_core.clients import minio_client

    try:
        data = await minio_client.download_bytes(storage_key)
    except Exception as exc:
        return f"Error: could not download document ({exc})"

    import pandas as pd

    try:
        if mime == "text/csv" or storage_key.lower().endswith(".csv"):
            frame = pd.read_csv(io.BytesIO(data))
        else:
            frame = pd.read_excel(io.BytesIO(data))
    except Exception as exc:
        return f"Error: could not parse spreadsheet ({exc})"

    # Return a compact deterministic profile + let the agent reason over it
    profile = [
        f"Shape: {frame.shape[0]} rows x {frame.shape[1]} columns",
        f"Columns: {', '.join(map(str, frame.columns))}",
    ]
    numeric = frame.select_dtypes(include="number")
    if not numeric.empty:
        stats = numeric.describe().loc[["mean", "min", "max"]].round(3).to_dict()
        for column, values in list(stats.items())[:15]:
            profile.append(f"{column}: mean={values.get('mean')}, min={values.get('min')}, max={values.get('max')}")
    head = frame.head(10).to_csv(index=False)
    return f"Question: {question}\n\nDataset profile:\n" + "\n".join(profile) + f"\n\nFirst rows:\n{head[:4000]}"


# --------------------------------------------------------------------- app assembly
async def run() -> None:
    from nexus_core.config import get_settings

    settings = get_settings()
    setup_logging(settings.log_level)
    log.info("starting nexus-mcp-server")

    # Read-only DB + infra for the scoped tools
    from nexus_core.db.session import init_engine

    init_engine(settings.database_url, pool_size=5)

    from nexus_core.clients.qdrant_client import init_qdrant

    init_qdrant()

    import uvicorn

    app = mcp.streamable_http_app()

    # Capture the bearer token for tool functions (version-robust middleware)
    from starlette.middleware.base import BaseHTTPMiddleware
    from starlette.requests import Request as StarletteRequest

    class BearerCaptureMiddleware(BaseHTTPMiddleware):
        async def dispatch(self, request: StarletteRequest, call_next):
            auth = request.headers.get("authorization", "")
            token = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
            CURRENT_BEARER_TOKEN.set(token)
            return await call_next(request)

    from mcp_server.security import CURRENT_BEARER_TOKEN

    app.add_middleware(BearerCaptureMiddleware)

    config = uvicorn.Config(app, host="0.0.0.0", port=8081, log_level="info")
    server = uvicorn.Server(config)
    await server.serve()


if __name__ == "__main__":
    asyncio.run(run())
