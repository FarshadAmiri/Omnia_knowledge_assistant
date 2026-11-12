"""Central, environment-driven configuration for all NEXUS services.

Every service imports `get_settings()` (cached). Nothing about models,
endpoints or credentials is hardcoded in application logic.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # -- Global / security -----------------------------------------------------
    app_name: str = "NEXUS"
    environment: Literal["development", "production"] = "development"
    log_level: str = "INFO"
    secret_key: str = "change-me-generate-a-real-secret"
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 30
    refresh_token_expire_days: int = 7
    cors_origins: str = "http://localhost:3000,http://localhost"
    # Initial platform administrator (created by scripts/seed.py)
    platform_admin_email: str = "admin@nexus.dev"
    platform_admin_password: str = "change-me-immediately"

    # -- PostgreSQL ------------------------------------------------------------
    database_url: str = "postgresql+asyncpg://nexus:nexus-dev-password@postgres:5432/nexus"
    db_pool_size: int = 10
    db_max_overflow: int = 20

    # -- Redis -------------------------------------------------------------------
    redis_url: str = "redis://redis:6379/0"

    # -- RabbitMQ ---------------------------------------------------------------
    rabbitmq_url: str = "amqp://nexus:nexus-dev-password@rabbitmq:5672/"

    # -- MinIO / S3 ---------------------------------------------------------------
    minio_endpoint: str = "minio:9000"
    minio_access_key: str = "nexus-minio"
    minio_secret_key: str = "nexus-minio-dev-password"
    minio_bucket: str = "nexus-documents"
    minio_secure: bool = False

    # -- Qdrant ------------------------------------------------------------------
    qdrant_url: str = "http://qdrant:6333"
    qdrant_api_key: str | None = None
    qdrant_collection_prefix: str = "nexus_"

    # -- LLM (external OpenAI-compatible server, e.g. vLLM) ----------------------
    llm_base_url: str = "http://host.docker.internal:8000/v1"
    llm_api_key: str = "sk-no-key-required"
    llm_model: str = "default"
    llm_timeout: int = 120
    llm_max_retries: int = 2
    llm_max_output_tokens: int = 4096
    # Extra kwargs passed as `chat_template_kwargs` on every chat request —
    # e.g. disable Qwen3 thinking mode: {"enable_thinking": false}.
    llm_chat_template_kwargs: str = '{"enable_thinking": false}'

    # -- Embeddings ---------------------------------------------------------------
    embedding_base_url: str = "http://host.docker.internal:8001/v1"
    embedding_api_key: str = "sk-no-key-required"
    embedding_model: str = "bge-m3"
    embedding_dimensions: int = 1024
    embedding_batch_size: int = 32
    embedding_timeout: int = 60

    # -- Reranker (optional) -------------------------------------------------------
    reranker_base_url: str | None = None
    reranker_api_key: str | None = None
    reranker_model: str = "bge-reranker-v2-m3"
    reranker_timeout: int = 30

    # -- Rust ingestion-support service -------------------------------------------
    rust_service_enabled: bool = True
    rust_service_url: str = "http://rust-ingestion:8090"
    rust_service_token: str = "internal-dev-token"
    max_upload_size_mb: int = 25

    # -- Agent runtime --------------------------------------------------------------
    agent_max_iterations: int = 5
    agent_max_parallel_tasks: int = 3
    agent_max_tool_calls: int = 10
    agent_execution_timeout_seconds: int = 300
    agent_token_budget: int = 60000
    agent_checkpointing: bool = True
    crew_research_enabled: bool = True
    crew_max_workers: int = 3

    # -- MCP / tools ----------------------------------------------------------------
    mcp_server_url: str = "http://mcp-server:8081/mcp"
    internal_secret: str = "internal-dev-secret"
    web_search_provider: Literal["duckduckgo", "tavily"] = "duckduckgo"
    tavily_api_key: str | None = None
    web_fetch_max_bytes: int = 2_000_000
    web_fetch_timeout: int = 20

    # -- Observability -----------------------------------------------------------------
    enable_otel: bool = False
    otel_exporter_otlp_endpoint: str | None = None
    enable_langfuse: bool = True
    langfuse_public_key: str | None = None
    langfuse_secret_key: str | None = None
    langfuse_host: str | None = None
    enable_metrics: bool = True

    # -- Rate limiting ------------------------------------------------------------
    rate_limit_auth_per_minute: int = 20
    rate_limit_chat_per_minute: int = 30

    # Context management (memory buffer + hierarchical summarization).
    # Maintenance jobs (summarization, memory extraction) run on a dedicated
    # low-priority queue with prefetch=1 so user executions always win.
    context_buffer_messages: int = 12        # verbatim recent messages kept in context
    context_summarize_threshold: int = 12    # new messages since last summary trigger a job
    context_summary_max_tokens: int = 350
    memory_extraction_enabled: bool = True
    memory_max_per_exchange: int = 3

    # Semantic cache (platform-level; per-conversation toggles still apply on top).
    # Research note: caching benefits FAQ-style traffic over stable corpora; it must
    # NEVER serve answers after knowledge changes (handled by tenant doc-version
    # invalidation) and must skip tool/web-assisted or low-quality answers.
    semantic_cache_enabled: bool = True
    semantic_cache_similarity: float = 0.92
    semantic_cache_ttl_hours: int = 24

    # Break-glass admin bootstrap (see docs/security.md): when set, POST
    # /auth/setup-admin with this token creates a platform admin. Generate via
    # python -c "import secrets; print(secrets.token_urlsafe(32))"
    admin_setup_token: str | None = None

    # Optional judge LLM used by the admin evaluation system for answer-quality
    # scoring (OpenAI-compatible; defaults to the main LLM when unset)
    judge_base_url: str | None = None
    judge_api_key: str | None = None
    judge_model: str | None = None

    allowed_extensions: str = "pdf,docx,txt,md,csv,xlsx,html,htm,zip"

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def allowed_extension_list(self) -> list[str]:
        return {e.strip().lower() for e in self.allowed_extensions.split(",") if e.strip()}

    @property
    def langfuse_enabled(self) -> bool:
        return bool(self.enable_langfuse and self.langfuse_public_key and self.langfuse_secret_key)


@lru_cache
def get_settings() -> Settings:
    return Settings()
