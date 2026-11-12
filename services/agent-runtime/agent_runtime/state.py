"""Typed agent state — explicit, serializable, no hidden magic."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from typing import Any

from nexus_core.schemas.common import ConversationConfig, RetrievedChunk


@dataclass
class PlanStep:
    id: str
    type: str  # rag_retrieval | web_search | web_fetch | tool | analysis
    description: str
    query: str | None = None
    kb_ids: list[str] = field(default_factory=list)


@dataclass
class ToolCallRecord:
    tool_call_id: str
    tool: str
    arguments: dict[str, Any] = field(default_factory=dict)
    ok: bool = False
    summary: str = ""
    duration_ms: int = 0


@dataclass
class AgentState:
    # Identity / scope (resolved server-side; never from client input)
    execution_id: str = ""
    conversation_id: str = ""
    tenant_id: str = ""
    user_id: str = ""
    authorized_kb_ids: list[str] = field(default_factory=list)
    capability_token: str = ""

    # Input
    query: str = ""
    history: list[dict[str, str]] = field(default_factory=list)  # [{role, content}]
    assistant_system_prompt: str | None = None
    config: dict[str, Any] = field(default_factory=dict)  # ConversationConfig snapshot

    # Human-in-the-loop (persisted in execution.agent_state between jobs)
    clarifications: list[dict[str, str]] = field(default_factory=list)  # [{question, answer}]
    stop_asking: bool = False
    awaiting_input: dict[str, Any] | None = None  # {question, reason, encounter} when paused

    # Semantic cache
    cache_hit: dict[str, Any] | None = None  # {query, similarity, cached_at}

    # Context management
    context_summary: str | None = None      # hierarchical rolling summary (older messages)
    user_memories: list[str] = field(default_factory=list)  # durable facts about the user
    user_role_context: str | None = None    # org role + responsibilities (role-aware RAG)

    # Query expansion results (computed once in plan, reused by retrieval + web)
    expanded_queries: list[str] = field(default_factory=list)
    expanded_keywords: list[str] = field(default_factory=list)

    # Response confidence (computed in validate)
    confidence: dict[str, Any] | None = None

    # Orchestration outputs
    intent: str = ""  # chitchat|rag|web_research|hybrid|data_analysis
    complexity: str = ""  # simple|moderate|complex
    classification_reasoning: str = ""
    plan: list[PlanStep] = field(default_factory=list)
    evidence: list[RetrievedChunk] = field(default_factory=list)
    web_evidence: list[dict[str, Any]] = field(default_factory=list)  # [{url,title,snippet}]
    tool_calls: list[ToolCallRecord] = field(default_factory=list)
    crew_summary: str | None = None
    iteration: int = 0
    evidence_sufficient: bool = False
    evidence_gaps: list[str] = field(default_factory=list)

    # Output
    response_text: str = ""
    citations: list[dict[str, Any]] = field(default_factory=list)
    usage: dict[str, int] = field(default_factory=lambda: {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0})
    error: str | None = None

    def cfg(self) -> ConversationConfig:
        try:
            return ConversationConfig(**(self.config or {}))
        except Exception:
            return ConversationConfig()

    def message_history(self, limit: int = 12) -> list[dict[str, str]]:
        return self.history[-limit:]
