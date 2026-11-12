"""PydanticAI agents with typed, validated outputs.

Specialized, bounded agents — no free-form autonomy:
* QueryClassifier    → intent + complexity (structured)
* ExecutionPlanner   → bounded plan steps (structured)
* EvidenceEvaluator  → sufficiency verdict + gaps (structured)
* CitationValidator  → deterministic checks + LLM-assisted flagging
"""

from __future__ import annotations

import json
from typing import Literal

from pydantic import BaseModel, Field
from pydantic_ai import Agent
from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.providers.openai import OpenAIProvider

from nexus_core.config import get_settings
from nexus_core.logging import get_logger

log = get_logger(__name__)


def _model_settings() -> dict:
    """Deterministic settings for utility agents (classification/planning/evaluation
    must be stable across runs) + chat_template_kwargs extra_body (e.g. disable
    Qwen3 thinking)."""
    import json as _json

    from nexus_core.config import get_settings

    settings: dict = {"temperature": 0.1}
    raw = (get_settings().llm_chat_template_kwargs or "").strip()
    if not raw:
        return settings
    try:
        parsed = _json.loads(raw)
        if isinstance(parsed, dict):
            settings["extra_body"] = {"chat_template_kwargs": parsed}
    except Exception:
        pass
    return settings


def _model() -> OpenAIChatModel:
    settings = get_settings()
    provider = OpenAIProvider(
        base_url=settings.llm_base_url,
        api_key=settings.llm_api_key or "sk-no-key-required",
    )
    return OpenAIChatModel(settings.llm_model, provider=provider)


# ------------------------------------------------------------------ output models
class Classification(BaseModel):
    intent: Literal["chitchat", "rag", "web_research", "hybrid", "data_analysis"]
    complexity: Literal["simple", "moderate", "complex"]
    reasoning: str = ""
    needs_decomposition: bool = False


class PlanStepOut(BaseModel):
    id: str = Field(description="short id like s1, s2")
    type: Literal["rag_retrieval", "web_search", "web_fetch", "tool", "analysis"]
    description: str
    query: str | None = None
    kb_ids: list[str] = Field(default_factory=list)


class Plan(BaseModel):
    steps: list[PlanStepOut] = Field(max_length=6)


class EvidenceVerdict(BaseModel):
    sufficient: bool
    reasoning: str = ""
    gaps: list[str] = Field(default_factory=list, max_length=5)
    refined_query: str | None = None


class ClarificationDecision(BaseModel):
    """Orchestrator's decision on whether the user's request needs a short
    clarifying question (human-in-the-loop). Conservative: only ask when the
    answer would genuinely change the retrieval/answer strategy."""

    needed: bool = False
    question: str = ""
    reason: str = ""


# ------------------------------------------------------------------ agents
_classifier: Agent[None, Classification] | None = None
_planner: Agent[None, Plan] | None = None
_evaluator: Agent[None, EvidenceVerdict] | None = None
_clarifier: Agent[None, ClarificationDecision] | None = None


def classifier() -> Agent[None, Classification]:
    global _classifier
    if _classifier is None:
        _classifier = Agent(
            _model(),
            output_type=Classification,
            system_prompt=(
                "You classify user queries for a knowledge-assistant platform.\n"
                "intent:\n"
                "- chitchat: greetings, small talk, meta questions about the assistant\n"
                "- rag: answerable from the user's documents/knowledge bases\n"
                "- web_research: requires current external information\n"
                "- hybrid: combines internal documents and external/current info\n"
                "- data_analysis: computation over tabular data\n"
                "complexity: simple (one direct lookup/answer), moderate (multi-part), "
                "complex (multi-document comparison, investigation, multi-step research)\n"
                "needs_decomposition: true when the query has 2+ independent sub-questions."
            ),
        )
    return _classifier


def planner() -> Agent[None, Plan]:
    global _planner
    if _planner is None:
        _planner = Agent(
            _model(),
            output_type=Plan,
            system_prompt=(
                "You create short execution plans (max 4 steps) for a knowledge assistant.\n"
                "Each step is one of: rag_retrieval (search internal KBs; give a focused query),\n"
                "web_search (external lookup), tool (calculator/datetime/spreadsheet).\n"
                "Only include steps that are actually needed. rag_retrieval steps must carry a "
                "specific retrieval query. Never invent tool names."
            ),
        )
    return _planner


def evidence_evaluator() -> Agent[None, EvidenceVerdict]:
    global _evaluator
    if _evaluator is None:
        _evaluator = Agent(
            _model(),
            output_type=EvidenceVerdict,
            system_prompt=(
                "You judge whether retrieved evidence is sufficient to answer the user's question.\n"
                "sufficient=true when the evidence directly addresses the question with enough "
                "specific detail. If key aspects are missing, set sufficient=false and list the "
                "gaps; provide ONE improved retrieval query in refined_query that targets the gaps."
            ),
        )
    return _evaluator


def clarifier() -> Agent[None, ClarificationDecision]:
    global _clarifier
    if _clarifier is None:
        _clarifier = Agent(
            _model(),
            output_type=ClarificationDecision,
            system_prompt=(
                "You decide whether a knowledge-assistant should ask the user ONE short "
                "clarifying question before searching. The bar is HIGH: ask ONLY when the "
                "request is so ambiguous that any reasonable search would likely return the "
                "WRONG subject (e.g. 'tell me about the robot' in a multi-product corpus, or a "
                "pronoun with no antecedent). Do NOT ask when a reasonable default search would "
                "work, when the question names a concrete topic/product/number, when earlier "
                "clarifications already cover the gap, or for greetings/chitchat. When in doubt, "
                "do NOT ask — a grounded attempt with citations beats an interruption. The "
                "question must be self-contained and answerable in one short sentence."
            ),
        )
    return _clarifier


async def decide_clarification(
    query: str,
    history: list[dict[str, str]],
    plan_summary: str,
    prior_clarifications: list[dict[str, str]],
) -> ClarificationDecision:
    prior = "\n".join(f"Q: {c['question']} / A: {c['answer']}" for c in prior_clarifications[-3:]) or "(none yet)"
    recent = "\n".join(f"{m['role']}: {m['content'][:150]}" for m in history[-4:])
    prompt = (
        f"User request: {query}\n\n"
        f"Conversation context:\n{recent}\n\n"
        f"Planned steps: {plan_summary}\n\n"
        f"Already asked this execution:\n{prior}"
    )
    try:
        result = await clarifier().run(prompt, model_settings=_model_settings())
        return result.output
    except Exception:
        return ClarificationDecision(needed=False, reason="clarifier unavailable")


async def classify_query(query: str, history: list[dict[str, str]], kb_count: int) -> Classification:
    context = ""
    if history:
        recent = "\n".join(f"{m['role']}: {m['content'][:200]}" for m in history[-4:])
        context = f"Recent conversation:\n{recent}\n\n"
    available = f"{kb_count} knowledge base(s) available" if kb_count else "NO knowledge bases available"
    result = await classifier().run(f"{context}Query: {query}\n\nContext: {available}",
                                    model_settings=_model_settings())
    return result.output


async def build_plan(query: str, classification: Classification, kb_ids: list[str]) -> Plan:
    allowed_kb = ", ".join(kb_ids[:10]) if kb_ids else "none"
    result = await planner().run(
        f"Query: {query}\nIntent: {classification.intent} (complexity: {classification.complexity})\n"
        f"Authorized knowledge base ids: [{allowed_kb}]\n"
        "Produce a minimal execution plan. rag_retrieval kb_ids MUST be a subset of the authorized ids.",
        model_settings=_model_settings(),
    )
    # Defense-in-depth: strip any unauthorized kb ids from plan steps
    allowed = set(kb_ids)
    for step in result.output.steps:
        if step.kb_ids:
            step.kb_ids = [k for k in step.kb_ids if k in allowed] or kb_ids
    return result.output


async def evaluate_evidence(query: str, evidence_texts: list[str], tool_summaries: list[str]) -> EvidenceVerdict:
    evidence_block = "\n---\n".join(t[:1500] for t in evidence_texts[:12]) or "(no evidence retrieved)"
    tools_block = "\n".join(tool_summaries) or "(no tool results)"
    result = await evidence_evaluator().run(
        f"Question: {query}\n\nRetrieved evidence:\n{evidence_block}\n\nTool results:\n{tools_block}\n\n"
        "Is the evidence sufficient?",
        model_settings=_model_settings(),
    )
    return result.output


# ------------------------------------------------------------------ citation validation
CITATION_PATTERN_NOTE = (
    "Cite sources inline using bracketed numbers like [1], [2] referring to the numbered sources."
)


def validate_citations_deterministic(text: str, citation_count: int) -> dict:
    """Structural check: every [n] used must exist; return stats. No LLM involved."""
    import re

    used = {int(m) for m in re.findall(r"\[(\d{1,2})\]", text)}
    invalid = sorted(n for n in used if n < 1 or n > citation_count)
    return {
        "used_citations": sorted(used),
        "invalid_citations": invalid,
        "any_cited": bool(used),
        "all_valid": not invalid,
    }


def used_citation_indices(text: str, citation_count: int) -> list[int]:
    """All citation indices used in the text that are within the valid range."""
    import re

    used = {int(m) for m in re.findall(r"\[(\d{1,2})\]", text)}
    return sorted(n for n in used if 1 <= n <= citation_count)


def build_citations_from_chunks(text: str, chunks: list) -> list[dict]:
    """Build the citation list (index → chunk) for the numbers used in `text`."""
    import re

    used = sorted({int(m) for m in re.findall(r"\[(\d{1,2})\]", text) if 1 <= int(m) <= len(chunks)})
    citations = []
    for idx in used:
        chunk = chunks[idx - 1]
        citations.append({
            "index": idx,
            "document_id": chunk.document_id,
            "chunk_id": chunk.chunk_id,
            "knowledge_base_id": chunk.knowledge_base_id,
            "document_filename": chunk.document_filename,
            "page_number": chunk.page_number,
            "excerpt": chunk.content[:400],
            "score": round(chunk.score, 4),
        })
    return citations


def json_safe(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, default=str)
