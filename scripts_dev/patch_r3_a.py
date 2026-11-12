import re

# ================= expansion: queries + keywords (2-4) =================
src = open("packages/nexus-core/nexus_core/retrieval/expansion.py", encoding="utf-8").read()

old = '''SUMMARY_SYSTEM = ('''
# not present; patch the JSON instruction + function
src = src.replace(
    '''SUMMARY_SYSTEM''', '''SUMMARY_SYSTEM''')  # no-op guard

old_prompt = '''SUMMARY_SYSTEM = ('''
src = src.replace(old_prompt, old_prompt)  # no-op

src = src.replace(
    '''    "You rewrite a user question into focused search queries for a hybrid retrieval engine "
    "(semantic + keyword). Output strict JSON: {\\"queries\\": [\\"...\\"]} with 2-3 queries "
    "max plus the original intent preserved. Cover: exact terminology the user used, "
    "synonyms/related phrasing, and any sub-question implied by the question. "
    "Never answer the question."''',
    '''    "You rewrite a user question for a hybrid retrieval engine (semantic + keyword). "
    "The user may use wrong or domain-mismatched terms - YOU decide the correct domain "
    "terminology and search phrasing; never copy their errors blindly.\\n"
    "Output strict JSON:\\n"
    '{\\"queries\\": [\\"...\\'], \\"keywords\\": [\\"...\\']}\\n'
    "queries: 2-3 focused search queries (original intent preserved, corrected terminology).\\n"
    "keywords: 2-4 SHORT keywords or keyword PAIRS for web search (e.g. \\"battery safety\\", "
    "\\"Atlas-7 maintenance\\"), in the correct domain vocabulary.\\n"
    "Never answer the question."''')

old_fn = '''async def expand_query(query: str, max_variants: int = MAX_VARIANTS) -> list[str]:
    """Returns [original, *variants] (deduplicated). Never raises."""
    variants: list[str] = []
    try:
        result = await chat_completion(
            messages=[
                {"role": "system", "content": _SYSTEM},
                {"role": "user", "content": query[:2000]},
            ],
            temperature=0.1,
            max_tokens=300,
            response_format_json=True,
        )
        payload = json.loads(result.content)
        raw = payload.get("queries", []) if isinstance(payload, dict) else []
        for item in raw:
            if isinstance(item, str) and item.strip():
                variants.append(item.strip()[:400])
    except Exception:
        log.warning("query expansion failed — using original query only")
        return [query]

    seen = {query.lower()}
    out = [query]
    for v in variants[:max_variants]:
        if v.lower() not in seen:
            seen.add(v.lower())
            out.append(v)
    return out'''

new_fn = '''class ExpandResult:
    """Expanded queries + 2-4 web-search keywords (LLM-corrected terminology)."""

    def __init__(self, queries: list[str], keywords: list[str]):
        self.queries = queries
        self.keywords = keywords


async def expand_query(query: str, max_variants: int = MAX_VARIANTS) -> ExpandResult:
    """Returns expanded queries + keywords. Never raises; falls back to the original query."""
    queries: list[str] = []
    keywords: list[str] = []
    try:
        result = await chat_completion(
            messages=[
                {"role": "system", "content": _SYSTEM},
                {"role": "user", "content": query[:2000]},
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
    return ExpandResult(queries=out, keywords=kws)'''

assert old_fn in src, "expand fn missing"
src = src.replace(old_fn, new_fn)
open("packages/nexus-core/nexus_core/retrieval/expansion.py", "w", encoding="utf-8", newline="\n").write(src)
print("1. expansion returns queries + keywords")

# ============ engine: accept pre-expanded queries ============
src = open("packages/nexus-core/nexus_core/retrieval/engine.py", encoding="utf-8").read()
src = src.replace(
    "    document_ids: list[str] | None = None\n    query_expansion: bool = False",
    "    document_ids: list[str] | None = None\n    query_expansion: bool = False\n    expanded_queries: list[str] | None = None")
src = src.replace(
    "        queries = [request.query]\n        if request.query_expansion:\n            queries = (await expand_query(request.query))[:_FUSION_MAX_QUERIES]",
    "        if request.expanded_queries:\n            queries = request.expanded_queries[:_FUSION_MAX_QUERIES]\n        else:\n            queries = [request.query]\n            if request.query_expansion:\n                queries = (await expand_query(request.query))[:_FUSION_MAX_QUERIES]")
open("packages/nexus-core/nexus_core/retrieval/engine.py", "w", encoding="utf-8", newline="\n").write(src)
print("2. engine accepts pre-expanded queries")
