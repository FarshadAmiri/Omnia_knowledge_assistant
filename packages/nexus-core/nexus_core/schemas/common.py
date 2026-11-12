"""Shared Pydantic schemas (used by API, workers and agent runtime)."""

from __future__ import annotations

import uuid
from typing import Any, Generic, Literal, TypeVar

from pydantic import BaseModel, Field, field_validator, model_validator

T = TypeVar("T")


class ErrorBody(BaseModel):
    code: str
    message: str
    details: dict[str, Any] = Field(default_factory=dict)


class ErrorResponse(BaseModel):
    error: ErrorBody


class Page(BaseModel, Generic[T]):
    items: list[T]
    total: int
    page: int
    page_size: int


# --------------------------------------------------------------- conversation config
class RetrievalConfig(BaseModel):
    mode: Literal["dense", "sparse", "hybrid"] = "hybrid"
    knowledge_base_ids: list[uuid.UUID] = Field(default_factory=list)
    document_ids: list[uuid.UUID] = Field(default_factory=list)  # optional pinning to specific docs
    top_k: int = Field(default=10, ge=1, le=50)
    similarity_threshold: float = Field(default=0.0, ge=0.0, le=1.0)
    hybrid_alpha: float = Field(default=0.5, ge=0.0, le=1.0)
    reranking_enabled: bool = False
    final_top_k: int = Field(default=5, ge=1, le=20)
    query_expansion: bool = Field(default=False, description="LLM generates focused sub-queries")
    rag_fusion: bool = Field(default=False, description="Retrieve per sub-query and fuse with RRF")


class AgentsConfig(BaseModel):
    dynamic_routing: bool = True
    query_decomposition: bool = True
    allow_crew_research: bool = True
    max_iterations: int = Field(default=5, ge=1, le=10)
    max_parallel_tasks: int = Field(default=3, ge=1, le=5)


class HumanInTheLoopConfig(BaseModel):
    """Orchestrator may ask the user short clarifying questions when the request is ambiguous."""

    enabled: bool = False
    max_clarifications: int | None = Field(default=2, ge=0, le=10)  # None = unlimited
    allow_stop_asking: bool = True  # user can answer "stop asking, continue"


class CacheConfig(BaseModel):
    semantic_enabled: bool = False
    similarity_threshold: float = Field(default=0.92, ge=0.5, le=1.0)


class ToolsConfig(BaseModel):
    web_search_enabled: bool = False
    web_fetch_enabled: bool = False
    calculator_enabled: bool = True
    datetime_enabled: bool = True
    spreadsheet_enabled: bool = False


class GenerationConfig(BaseModel):
    model_profile: str = "default"
    temperature: float = Field(default=0.2, ge=0.0, le=2.0)
    max_output_tokens: int = Field(default=2048, ge=128, le=8192)
    citation_required: bool = True
    response_style: Literal["concise", "balanced", "detailed"] = "balanced"


class ConversationConfig(BaseModel):
    """Per-conversation configuration. Versioned on every update."""

    retrieval: RetrievalConfig = Field(default_factory=RetrievalConfig)
    agents: AgentsConfig = Field(default_factory=AgentsConfig)
    human_in_the_loop: HumanInTheLoopConfig = Field(default_factory=HumanInTheLoopConfig)
    cache: CacheConfig = Field(default_factory=CacheConfig)
    tools: ToolsConfig = Field(default_factory=ToolsConfig)
    generation: GenerationConfig = Field(default_factory=GenerationConfig)

    @model_validator(mode="after")
    def check_final_top_k(self) -> "ConversationConfig":
        if self.retrieval.final_top_k > self.retrieval.top_k:
            raise ValueError("final_top_k cannot exceed top_k")
        # RAG fusion runs retrieval per expanded sub-query; fusion implies
        # expansion AND decomposition (one user-facing option drives all three).
        if self.retrieval.rag_fusion:
            self.retrieval.query_expansion = True
            self.agents.query_decomposition = True
        return self


DEFAULT_CONVERSATION_CONFIG = ConversationConfig()

# ----------------------------------------------------------------- chunking options
class ChunkingConfig(BaseModel):
    strategy: Literal["recursive", "fixed", "structure"] = "recursive"
    chunk_size: int = Field(default=1000, ge=100, le=8000)
    chunk_overlap: int = Field(default=150, ge=0, le=2000)

    @model_validator(mode="after")
    def check_overlap(self) -> "ChunkingConfig":
        if self.chunk_overlap >= self.chunk_size:
            raise ValueError("chunk_overlap must be smaller than chunk_size")
        return self


DEFAULT_CHUNKING = ChunkingConfig()


# ------------------------------------------------------------------- retrieval types
class RetrievedChunk(BaseModel):
    """A chunk as returned by the retrieval engine (post fusion/rerank)."""

    chunk_id: str
    document_id: str
    knowledge_base_id: str
    document_filename: str = ""
    page_number: int | None = None
    heading: str | None = None
    content: str
    score: float = 0.0
    rerank_score: float | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class WebEvidence(BaseModel):
    """A web result kept alongside document chunks as citable evidence."""

    url: str
    title: str = ""
    snippet: str = ""
    source_engine: str = "web_search"


class Citation(BaseModel):
    index: int
    document_id: str
    chunk_id: str
    knowledge_base_id: str
    document_filename: str
    page_number: int | None = None
    excerpt: str
    score: float = 0.0
