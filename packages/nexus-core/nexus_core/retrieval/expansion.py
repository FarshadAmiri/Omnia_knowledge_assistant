"""LLM query expansion for RAG fusion.

Generates a small, bounded set of focused sub-queries from the user's query.
Falls back to the original query alone on any failure — expansion is an
enhancement, never a hard dependency.
"""

from __future__ import annotations

import json

from nexus_core.clients.llm_client import chat_completion
from nexus_core.logging import get_logger

log = get_logger(__name__)

MAX_VARIANTS = 3

_SYSTEM = (
    "You rewrite a user question for a hybrid retrieval engine (semantic + keyword). "
    "The user may use wrong or domain-mismatched terms - YOU decide the correct domain "
    "terminology and search phrasing; never copy their errors blindly.\n"
    "Output strict JSON:\n"
    '{\"queries\": [\"...\'], \"keywords\": [\"...\']}\n'
    "queries: 2-3 focused search queries (original intent preserved, corrected terminology).\n"
    "keywords: 2-4 SHORT keywords or keyword PAIRS for web search (e.g. \"battery safety\", "
    "\"Atlas-7 maintenance\"), in the correct domain vocabulary.\n"
    "Never answer the question."
)


class ExpandResult:
    """Expanded queries + 2-4 web-search keywords (LLM-corrected terminology)."""

    def __init__(self, queries: list[str], keywords: list[str]):
        self.queries = queries
        self.keywords = keywords


async def expand_query(query: str, max_variants: int = MAX_VARIANTS, role_context: str | None = None) -> ExpandResult:
    """Returns expanded queries + keywords. Never raises; falls back to the original query."""
    queries: list[str] = []
    keywords: list[str] = []
    try:
        result = await chat_completion(
            messages=[
                {"role": "system", "content": _SYSTEM},
                {"role": "user", "content": (f"[User context: {role_context[:300]}]\n\n" if role_context else "") + query[:2000]},
            ],
            temperature=0.1,
            max_tokens=350,
            response_format_json=True,
        )
        payload = json.loads(result.content)
        if isinstance(payload, dict):
            for item in payload.get("queries", []):
                if isinstance(item, str) and item.strip():
                    queries.append(item.strip()[:400])
            for item in payload.get("keywords", []):
                if isinstance(item, str) and item.strip():
                    keywords.append(item.strip()[:80])
    except Exception:
        log.warning("query expansion failed — using original query only")

    seen = {query.lower()}
    out = [query]
    for v in queries[:max_variants]:
        if v.lower() not in seen:
            seen.add(v.lower())
            out.append(v)

    kws = []
    for k in keywords[:4]:
        if k.lower() not in {x.lower() for x in kws}:
            kws.append(k)
    return ExpandResult(queries=out, keywords=kws)
