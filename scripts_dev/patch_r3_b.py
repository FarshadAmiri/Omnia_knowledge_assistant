import re

BASE = "/d/Git_repos/Omnia_knowledge_asisstant"
import os
os.chdir("D:/Git_repos/Omnia_knowledge_asisstant")

# ================= 1. AgentState: expansion + role context + confidence =================
src = open("services/agent-runtime/agent_runtime/state.py", encoding="utf-8").read()
old = '''    # Context management
    context_summary: str | None = None      # hierarchical rolling summary (older messages)
    user_memories: list[str] = field(default_factory=list)  # durable facts about the user'''
new = '''    # Context management
    context_summary: str | None = None      # hierarchical rolling summary (older messages)
    user_memories: list[str] = field(default_factory=list)  # durable facts about the user
    user_role_context: str | None = None    # org role + responsibilities (role-aware RAG)

    # Query expansion results (computed once in plan, reused by retrieval + web)
    expanded_queries: list[str] = field(default_factory=list)
    expanded_keywords: list[str] = field(default_factory=list)

    # Response confidence (computed in validate)
    confidence: dict[str, Any] | None = None'''
if old not in src:
    print("1. state fields already applied")
else:
    src = src.replace(old, new)
    open("services/agent-runtime/agent_runtime/state.py", "w", encoding="utf-8", newline="\n").write(src)
    print("1. state fields")
src = src.replace(old, new)
open("services/agent-runtime/agent_runtime/state.py", "w", encoding="utf-8", newline="\n").write(src)
print("1. state fields")

# ================= 2. models: membership job_title + responsibilities =================
src = open("packages/nexus-core/nexus_core/db/models.py", encoding="utf-8").read()
old = '''    role: Mapped[str] = mapped_column(String(30), default=Role.MEMBER, nullable=False)
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    organization: Mapped[Organization] = relationship(back_populates="members")'''
new = '''    role: Mapped[str] = mapped_column(String(30), default=Role.MEMBER, nullable=False)
    # Role-aware RAG: dense, admin-editable description of this member's role
    job_title: Mapped[str | None] = mapped_column(String(120))
    responsibilities: Mapped[str | None] = mapped_column(Text)
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    organization: Mapped[Organization] = relationship(back_populates="members")'''
assert old in src, "membership anchor"
src = src.replace(old, new)
open("packages/nexus-core/nexus_core/db/models.py", "w", encoding="utf-8", newline="\n").write(src)
print("2. membership columns")

# ================= 3. expansion: role-aware =================
src = open("packages/nexus-core/nexus_core/retrieval/expansion.py", encoding="utf-8").read()
src = src.replace(
    'async def expand_query(query: str, max_variants: int = MAX_VARIANTS) -> ExpandResult:',
    'async def expand_query(query: str, max_variants: int = MAX_VARIANTS, role_context: str | None = None) -> ExpandResult:')
src = src.replace(
    '''            messages=[
                {"role": "system", "content": _SYSTEM},
                {"role": "user", "content": query[:2000]},
            ],''',
    '''            messages=[
                {"role": "system", "content": _SYSTEM},
                {"role": "user", "content": (f"[User context: {role_context[:300]}]\\n\\n" if role_context else "") + query[:2000]},
            ],''')
open("packages/nexus-core/nexus_core/retrieval/expansion.py", "w", encoding="utf-8", newline="\n").write(src)
print("3. expansion role-aware")

# ================= 4. graph: expand once in plan, confidence in validate =================
src = open("services/agent-runtime/agent_runtime/graph.py", encoding="utf-8").read()

# 4a. plan node: expand once for rag/hybrid/web intents
old = '''    await ctx.emitter.emit("plan.created", {"steps": [
        {"id": s.id, "type": s.type, "description": s.description, "query": s.query, "kb_ids": s.kb_ids}
        for s in state.plan
    ]})
    return {"plan": state.plan}  # keep PlanStep objects (state is in-memory)'''
new = '''    # Query expansion (queries + 2-4 web keywords) — once, role-aware, reused
    # by retrieval AND web search. LLM corrects domain-mismatched user terms.
    state.expanded_queries = []
    state.expanded_keywords = []
    if cfg.retrieval.query_expansion and state.intent in ("rag", "hybrid", "web_research"):
        try:
            from nexus_core.retrieval.expansion import expand_query

            expanded = await expand_query(state.query, role_context=state.user_role_context)
            state.expanded_queries = expanded.queries
            state.expanded_keywords = expanded.keywords
        except Exception:
            log.warning("expansion failed in plan — continuing without")

    await ctx.emitter.emit("plan.created", {
        "steps": [
            {"id": s.id, "type": s.type, "description": s.description, "query": s.query, "kb_ids": s.kb_ids}
            for s in state.plan
        ],
        "expansion": {
            "queries": state.expanded_queries,
            "keywords": state.expanded_keywords,
        } if state.expanded_queries or state.expanded_keywords else None,
    })
    return {"plan": state.plan,  # keep PlanStep objects (state is in-memory)
            "expanded_queries": state.expanded_queries,
            "expanded_keywords": state.expanded_keywords}'''
assert old in src, "plan emit anchor"
src = src.replace(old, new)

# 4b. retrieve: pass pre-expanded queries
old = '''            result = await ctx.retrieval.retrieve(RetrievalRequest(
                query=step.query or state.query,
                knowledge_base_ids=[uuid.UUID(k) for k in (step.kb_ids or state.authorized_kb_ids)],
                mode=retrieval_cfg.mode,
                top_k=retrieval_cfg.top_k,
                similarity_threshold=retrieval_cfg.similarity_threshold,
                hybrid_alpha=retrieval_cfg.hybrid_alpha,
                reranking_enabled=retrieval_cfg.reranking_enabled,
                final_top_k=retrieval_cfg.final_top_k,
                document_ids=[str(d) for d in retrieval_cfg.document_ids] or None,
                query_expansion=retrieval_cfg.query_expansion,
            ))'''
new = '''            result = await ctx.retrieval.retrieve(RetrievalRequest(
                query=step.query or state.query,
                knowledge_base_ids=[uuid.UUID(k) for k in (step.kb_ids or state.authorized_kb_ids)],
                mode=retrieval_cfg.mode,
                top_k=retrieval_cfg.top_k,
                similarity_threshold=retrieval_cfg.similarity_threshold,
                hybrid_alpha=retrieval_cfg.hybrid_alpha,
                reranking_enabled=retrieval_cfg.reranking_enabled,
                final_top_k=retrieval_cfg.final_top_k,
                document_ids=[str(d) for d in retrieval_cfg.document_ids] or None,
                query_expansion=retrieval_cfg.query_expansion,
                expanded_queries=state.expanded_queries or None,
            ))'''
assert old in src, "retrieve anchor"
src = src.replace(old, new)

# 4c. tools: keyword-driven web loop
old = '''        # ---- iterative web research (tree-like refinement) -----------------
        # After the first search: expand into sub-queries and, when the
        # orchestrator judges the web evidence insufficient, search refined
        # terms. Budget is driven by the response style.
        if tool_name == "web_search" and record.ok and state.intent in ("web_research", "hybrid"):
            max_searches, max_rounds = style_budget()
            queries = [step.query or state.query]
            if cfg.retrieval.query_expansion:
                try:
                    from nexus_core.retrieval.expansion import expand_query

                    variants = (await expand_query(state.query))[:3]
                    queries = [q for q in variants if q] or queries
                except Exception:
                    pass
            searches_done = 1'''
new = '''        # ---- iterative web research (tree-like refinement) -----------------
        # Uses the expansion KEYWORDS from the plan stage (LLM-corrected
        # terminology): each keyword searched individually, then combined
        # pairs ("a + b"). Budget driven by the response style.
        if tool_name == "web_search" and record.ok and state.intent in ("web_research", "hybrid"):
            max_searches, max_rounds = style_budget()
            queries = [step.query or state.query]
            if state.expanded_keywords:
                queries.extend(state.expanded_keywords[: max(0, max_searches - 1)])
                if len(state.expanded_keywords) >= 2 and max_searches >= 3:
                    queries.append(f"{state.expanded_keywords[0]} {state.expanded_keywords[1]}")
            elif cfg.retrieval.query_expansion:
                try:
                    from nexus_core.retrieval.expansion import expand_query

                    expanded = await expand_query(state.query, role_context=state.user_role_context)
                    queries = expanded.queries or queries
                    state.expanded_keywords = expanded.keywords
                except Exception:
                    pass
            searches_done = 1'''
assert old in src, "tools web loop anchor"
src = src.replace(old, new)

# 4d. generate: role context in system prompt
old = '''    if state.user_memories:
        memory_lines = "\\n".join("- " + m for m in state.user_memories[:10])
        context_block += "\\n\\nKnown facts about this user (long-term memory):\\n" + memory_lines'''
new = '''    if state.user_memories:
        memory_lines = "\\n".join("- " + m for m in state.user_memories[:10])
        context_block += "\\n\\nKnown facts about this user (long-term memory):\\n" + memory_lines
    if state.user_role_context:
        context_block += (
            f"\\n\\nThe user's organizational role and responsibilities:\\n{state.user_role_context}\\n"
            "Tailor terminology, depth and emphasis to this role."
        )'''
assert old in src, "generate context anchor"
src = src.replace(old, new)

# 4e. validate: confidence heuristic
old = '''    citations = pai.build_citations_from_chunks(state.response_text, state.evidence)
    web_offset = len(state.evidence)'''
new = '''    citations = pai.build_citations_from_chunks(state.response_text, state.evidence)
    web_offset = len(state.evidence)

    # ---- response confidence (deterministic, explainable) ------------------
    total_sources = max(1, len(state.evidence) + len(state.web_evidence))
    cited_n = len(citations)
    coverage = min(1.0, cited_n / total_sources)
    sufficiency = 1.0 if state.evidence_sufficient else 0.4
    evidence_factor = min(1.0, len(state.evidence) / 5.0)
    confidence_score = round(0.35 * coverage + 0.4 * sufficiency + 0.25 * evidence_factor, 2)
    confidence_level = "high" if confidence_score >= 0.75 else ("medium" if confidence_score >= 0.5 else "low")
    state.confidence = {
        "score": confidence_score,
        "level": confidence_level,
        "basis": {
            "citation_coverage": round(coverage, 2),
            "evidence_sufficient": state.evidence_sufficient,
            "evidence_chunks": len(state.evidence),
        },
    }'''
assert old in src, "validate citations anchor"
src = src.replace(old, new)

# emit confidence inside validation.completed
old = '''    await ctx.emitter.emit("validation.completed", {
        "any_cited": stats["any_cited"], "all_valid": stats["all_valid"],
        "invalid_citations": stats["invalid_citations"], "citations_resolved": len(citations)})'''
new = '''    await ctx.emitter.emit("validation.completed", {
        "any_cited": stats["any_cited"], "all_valid": stats["all_valid"],
        "invalid_citations": stats["invalid_citations"], "citations_resolved": len(citations),
        "confidence": confidence_score, "confidence_level": confidence_level})'''
assert old in src, "validation emit anchor"
src = src.replace(old, new)

open("services/agent-runtime/agent_runtime/graph.py", "w", encoding="utf-8", newline="\n").write(src)
print("4. graph: expansion + role context + confidence")

# ================= 5. worker: role context load + confidence persist =================
src = open("services/agent-runtime/agent_runtime/worker.py", encoding="utf-8").read()
old = '''            # ---- context management (buffer + hierarchical summary + memories)
            from nexus_core.services import context_manager

            context_summary, buffered_history = await context_manager.build_context(session, conversation)'''
new = '''            # ---- role-aware RAG context (org role + responsibilities) ------
            membership_row = (
                await session.scalars(
                    select(models.OrganizationMember).where(
                        models.OrganizationMember.organization_id == conversation.tenant_id,
                        models.OrganizationMember.user_id == principal.user_id,
                    )
                )
            ).first()
            role_context = None
            if membership_row and (membership_row.job_title or membership_row.responsibilities):
                parts = []
                if membership_row.job_title:
                    parts.append(f"Role: {membership_row.job_title}")
                if membership_row.responsibilities:
                    parts.append(f"Responsibilities: {membership_row.responsibilities}")
                role_context = ". ".join(parts)[:500]

            # ---- context management (buffer + hierarchical summary + memories)
            from nexus_core.services import context_manager

            context_summary, buffered_history = await context_manager.build_context(session, conversation)'''
assert old in src, "worker role anchor"
src = src.replace(old, new)

old = '''                clarifications=list(saved_state.get("clarifications", [])),
                stop_asking=bool(saved_state.get("stop_asking", False)),
            )'''
new = '''                clarifications=list(saved_state.get("clarifications", [])),
                stop_asking=bool(saved_state.get("stop_asking", False)),
                user_role_context=role_context,
            )'''
assert old in src, "state construction anchor"
src = src.replace(old, new)

old = '''            execution.agent_state = {"intent": final_state.intent, "complexity": final_state.complexity,
                                     "iterations": final_state.iteration,
                                     "evidence_count": len(final_state.evidence),
                                     "crew_used": bool(final_state.crew_summary)}'''
new = '''            execution.agent_state = {"intent": final_state.intent, "complexity": final_state.complexity,
                                     "iterations": final_state.iteration,
                                     "evidence_count": len(final_state.evidence),
                                     "crew_used": bool(final_state.crew_summary),
                                     "confidence": getattr(final_state, "confidence", None)}'''
assert old in src, "agent_state persist anchor"
src = src.replace(old, new)

open("services/agent-runtime/agent_runtime/worker.py", "w", encoding="utf-8", newline="\n").write(src)
print("5. worker: role context + confidence persistence")

# ================= 6. upload endpoint: doc_metadata =================
src = open("services/api/app/routes/documents.py", encoding="utf-8").read()
old = '''    chunking: str | None = Form(default=None),
    origin: str | None = Form(default=None),
) -> dict:'''
new = '''    chunking: str | None = Form(default=None),
    origin: str | None = Form(default=None),
    doc_metadata: str | None = Form(default=None),
) -> dict:'''
assert old in src, "upload signature anchor"
src = src.replace(old, new)

old = '''        metadata_json={
            "chunking": chunk_cfg.model_dump(),
            "origin": origin or "upload",
        },'''
new = '''        metadata_json={
            "chunking": chunk_cfg.model_dump(),
            "origin": origin or "upload",
            **({"doc_metadata": doc_meta} if (doc_meta := _parse_doc_metadata(doc_metadata)) else {}),
        },'''
assert old in src, "metadata_json anchor"
src = src.replace(old, new)

helper = '''

def _parse_doc_metadata(raw: str | None) -> dict | None:
    """Parse user-provided document metadata (doc_type, department, tags...).
    Returns a flat dict of short values, or None when absent/invalid."""
    if not raw or not raw.strip():
        return None
    try:
        parsed = json.loads(raw)
    except Exception:
        return None
    if not isinstance(parsed, dict):
        return None
    out: dict = {}
    for key, value in parsed.items():
        k = str(key).strip().lower().replace(" ", "_")[:40]
        if not k:
            continue
        if isinstance(value, (str, int, float, bool)):
            out[k] = str(value)[:200]
        elif isinstance(value, list) and value:
            out[k] = ", ".join(str(v) for v in value[:10])[:300]
    return out or None'''
anchor = "async def _validate_and_fingerprint"
assert anchor in src
src = src.replace(anchor, helper.strip() + "\n\n\n" + anchor, 1)
open("services/api/app/routes/documents.py", "w", encoding="utf-8", newline="\n").write(src)
print("6. upload doc_metadata")

# ================= 7. pipeline: doc_metadata into Qdrant payload =================
src = open("packages/nexus-core/nexus_core/ingestion/pipeline.py", encoding="utf-8").read()
old = '''                    "uploaded_via": (document.metadata_json or {}).get("origin", "upload"),'''
new = '''                    "uploaded_via": (document.metadata_json or {}).get("origin", "upload"),
                    "doc_metadata": (document.metadata_json or {}).get("doc_metadata", {}),'''
assert old in src, "pipeline payload anchor"
src = src.replace(old, new)
open("packages/nexus-core/nexus_core/ingestion/pipeline.py", "w", encoding="utf-8", newline="\n").write(src)
print("7. pipeline doc_metadata payload")
