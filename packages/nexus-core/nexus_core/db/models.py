"""NEXUS relational schema — PostgreSQL is the authoritative store.

Enum-like columns are stored as strings (validated at the application layer) to
keep migrations painless. JSONB is used only for genuinely flexible payloads.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from nexus_core.db.base import (
    Base,
    JSONVariant,
    TimestampMixin,
    UUIDPrimaryKeyMixin,
)

# ---------------------------------------------------------------- enums (strings)
class Role:
    PLATFORM_ADMIN = "platform_admin"
    ORG_ADMIN = "org_admin"
    KB_MANAGER = "kb_manager"
    TEAM_MANAGER = "team_manager"
    MEMBER = "member"


ROLES = [Role.PLATFORM_ADMIN, Role.ORG_ADMIN, Role.KB_MANAGER, Role.TEAM_MANAGER, Role.MEMBER]


class Permission:
    READ = "read"
    UPLOAD = "upload"
    UPDATE = "update"
    DELETE = "delete"
    MANAGE = "manage"


PERMISSIONS = [Permission.READ, Permission.UPLOAD, Permission.UPDATE, Permission.DELETE, Permission.MANAGE]


class Visibility:
    PRIVATE = "private"
    ORGANIZATION = "organization"


class DocumentStatus:
    PENDING = "pending"
    PROCESSING = "processing"
    INDEXED = "indexed"
    FAILED = "failed"


class JobStatus:
    QUEUED = "queued"
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"


class ExecutionStatus:
    QUEUED = "queued"
    RUNNING = "running"
    WAITING_INPUT = "waiting_input"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


# ---------------------------------------------------------------- identity
class User(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "users"

    email: Mapped[str] = mapped_column(String(320), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    full_name: Mapped[str] = mapped_column(String(200), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    is_platform_admin: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    memberships: Mapped[list["OrganizationMember"]] = relationship(back_populates="user", cascade="all, delete-orphan")


class Organization(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "organizations"

    name: Mapped[str] = mapped_column(String(200), nullable=False)
    slug: Mapped[str] = mapped_column(String(80), unique=True, index=True, nullable=False)
    type: Mapped[str] = mapped_column(String(20), default="organization", nullable=False)  # personal|organization
    status: Mapped[str] = mapped_column(String(20), default="active", nullable=False)

    members: Mapped[list["OrganizationMember"]] = relationship(back_populates="organization", cascade="all, delete-orphan")
    teams: Mapped[list["Team"]] = relationship(back_populates="organization", cascade="all, delete-orphan")


class OrganizationMember(Base, UUIDPrimaryKeyMixin):
    __tablename__ = "organization_members"
    __table_args__ = (UniqueConstraint("organization_id", "user_id", name="unique_org_user"),)

    organization_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("organizations.id", ondelete="CASCADE"), index=True, nullable=False
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    role: Mapped[str] = mapped_column(String(30), default=Role.MEMBER, nullable=False)
    # Role-aware RAG: dense, admin-editable description of this member's role
    job_title: Mapped[str | None] = mapped_column(String(120))
    responsibilities: Mapped[str | None] = mapped_column(Text)
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    organization: Mapped[Organization] = relationship(back_populates="members")
    user: Mapped[User] = relationship(back_populates="memberships")


class Team(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "teams"

    organization_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("organizations.id", ondelete="CASCADE"), index=True, nullable=False
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)

    organization: Mapped[Organization] = relationship(back_populates="teams")
    members: Mapped[list["TeamMember"]] = relationship(back_populates="team", cascade="all, delete-orphan")


class TeamMember(Base, UUIDPrimaryKeyMixin):
    __tablename__ = "team_members"
    __table_args__ = (UniqueConstraint("team_id", "user_id", name="unique_team_user"),)

    team_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("teams.id", ondelete="CASCADE"), index=True, nullable=False
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    team: Mapped[Team] = relationship(back_populates="members")


class ResourcePermission(Base, UUIDPrimaryKeyMixin):
    """Fine-grained grant on a resource (knowledge_base, assistant) to a principal."""

    __tablename__ = "resource_permissions"
    __table_args__ = (
        UniqueConstraint("resource_type", "resource_id", "principal_type", "principal_id", "permission",
                         name="unique_grant"),
        Index("ix_resource_lookup", "resource_type", "resource_id"),
        Index("ix_principal_lookup", "principal_type", "principal_id"),
    )

    resource_type: Mapped[str] = mapped_column(String(50), nullable=False)
    resource_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    principal_type: Mapped[str] = mapped_column(String(20), nullable=False)  # user|team
    principal_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    permission: Mapped[str] = mapped_column(String(30), nullable=False)
    granted_by: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class RefreshToken(Base, UUIDPrimaryKeyMixin):
    """Stateful refresh tokens (hashed) enabling revocation."""

    __tablename__ = "refresh_tokens"

    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    token_hash: Mapped[str] = mapped_column(String(128), unique=True, index=True, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


# ---------------------------------------------------------------- model profiles
class EmbeddingProfile(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "embedding_profiles"

    tenant_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    model: Mapped[str] = mapped_column(String(200), nullable=False)
    base_url: Mapped[str] = mapped_column(String(500), nullable=False)
    dimensions: Mapped[int] = mapped_column(Integer, nullable=False)
    is_default: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    configuration: Mapped[dict] = mapped_column(JSONVariant, default=dict)


class ModelProfile(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "model_profiles"

    tenant_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), index=True)
    name: Mapped[str] = mapped_column(String(120), unique=True, nullable=False)
    model: Mapped[str] = mapped_column(String(200), nullable=False)
    base_url: Mapped[str] = mapped_column(String(500), nullable=False)
    is_default: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    configuration: Mapped[dict] = mapped_column(JSONVariant, default=dict)  # temperature, max_tokens...


class RerankerProfile(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "reranker_profiles"

    tenant_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), index=True)
    name: Mapped[str] = mapped_column(String(120), unique=True, nullable=False)
    model: Mapped[str] = mapped_column(String(200), nullable=False)
    base_url: Mapped[str | None] = mapped_column(String(500))
    is_default: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)


# ---------------------------------------------------------------- knowledge
class KnowledgeBase(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "knowledge_bases"

    tenant_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    owner_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id"), index=True, nullable=False)
    visibility: Mapped[str] = mapped_column(String(20), default="private", nullable=False)
    embedding_profile_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("embedding_profiles.id", ondelete="SET NULL")
    )
    status: Mapped[str] = mapped_column(String(20), default="active", nullable=False)
    chunking: Mapped[dict] = mapped_column(JSONVariant, default=dict)  # {strategy, chunk_size, chunk_overlap}

    embedding_profile: Mapped[EmbeddingProfile | None] = relationship(lazy="selectin")
    documents: Mapped[list["Document"]] = relationship(back_populates="knowledge_base", cascade="all, delete-orphan")


class Document(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "documents"

    knowledge_base_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("knowledge_bases.id", ondelete="CASCADE"), index=True, nullable=False
    )
    tenant_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), index=True, nullable=False)
    filename: Mapped[str] = mapped_column(String(500), nullable=False)
    mime_type: Mapped[str] = mapped_column(String(120), default="application/octet-stream", nullable=False)
    file_size: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    storage_key: Mapped[str] = mapped_column(String(600), nullable=False)
    checksum: Mapped[str | None] = mapped_column(String(128), index=True)
    status: Mapped[str] = mapped_column(String(20), default=DocumentStatus.PENDING, index=True, nullable=False)
    current_version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    error_message: Mapped[str | None] = mapped_column(Text)
    metadata_json: Mapped[dict] = mapped_column("metadata", JSONVariant, default=dict)
    uploaded_by: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id"), nullable=False)

    knowledge_base: Mapped[KnowledgeBase] = relationship(back_populates="documents")
    versions: Mapped[list["DocumentVersion"]] = relationship(back_populates="document", cascade="all, delete-orphan")
    chunks: Mapped[list["DocumentChunk"]] = relationship(back_populates="document", cascade="all, delete-orphan")


class DocumentVersion(Base, UUIDPrimaryKeyMixin):
    __tablename__ = "document_versions"
    __table_args__ = (UniqueConstraint("document_id", "version_number", name="unique_doc_version"),)

    document_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE"), index=True, nullable=False
    )
    version_number: Mapped[int] = mapped_column(Integer, nullable=False)
    storage_key: Mapped[str] = mapped_column(String(600), nullable=False)
    checksum: Mapped[str | None] = mapped_column(String(128))
    processing_status: Mapped[str] = mapped_column(String(20), default=DocumentStatus.PENDING, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    document: Mapped[Document] = relationship(back_populates="versions")


class DocumentChunk(Base, UUIDPrimaryKeyMixin):
    __tablename__ = "document_chunks"
    __table_args__ = (Index("ix_chunk_doc_index", "document_id", "chunk_index"),)

    document_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE"), index=True, nullable=False
    )
    document_version_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True))
    chunk_index: Mapped[int] = mapped_column(Integer, nullable=False)
    page_number: Mapped[int | None] = mapped_column(Integer)
    heading: Mapped[str | None] = mapped_column(String(500))
    content: Mapped[str] = mapped_column(Text, nullable=False)
    metadata_json: Mapped[dict] = mapped_column("metadata", JSONVariant, default=dict)
    token_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    document: Mapped[Document] = relationship(back_populates="chunks")


class IngestionJob(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "ingestion_jobs"

    document_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE"), index=True, nullable=False
    )
    document_version_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True))
    job_type: Mapped[str] = mapped_column(String(40), default="ingest", nullable=False)  # ingest|reindex
    status: Mapped[str] = mapped_column(String(20), default=JobStatus.QUEUED, index=True, nullable=False)
    progress: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    error_message: Mapped[str | None] = mapped_column(Text)
    retry_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


# ---------------------------------------------------------------- assistants
class Assistant(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "assistants"

    tenant_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    owner_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id"), index=True, nullable=False)
    visibility: Mapped[str] = mapped_column(String(20), default="private", nullable=False)
    system_prompt: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), default="active", nullable=False)
    default_configuration: Mapped[dict | None] = mapped_column(JSONVariant)

    knowledge_bases: Mapped[list["AssistantKnowledgeBase"]] = relationship(
        back_populates="assistant", cascade="all, delete-orphan"
    )
    tool_permissions: Mapped[list["AssistantToolPermission"]] = relationship(
        back_populates="assistant", cascade="all, delete-orphan"
    )


class AssistantKnowledgeBase(Base, UUIDPrimaryKeyMixin):
    __tablename__ = "assistant_knowledge_bases"
    __table_args__ = (UniqueConstraint("assistant_id", "knowledge_base_id", name="unique_assistant_kb"),)

    assistant_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("assistants.id", ondelete="CASCADE"), index=True, nullable=False
    )
    knowledge_base_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("knowledge_bases.id", ondelete="CASCADE"), index=True, nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    assistant: Mapped[Assistant] = relationship(back_populates="knowledge_bases")


class AssistantToolPermission(Base, UUIDPrimaryKeyMixin):
    __tablename__ = "assistant_tool_permissions"
    __table_args__ = (UniqueConstraint("assistant_id", "tool_id", name="unique_assistant_tool"),)

    assistant_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("assistants.id", ondelete="CASCADE"), index=True, nullable=False
    )
    tool_id: Mapped[str] = mapped_column(String(120), nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    configuration: Mapped[dict] = mapped_column(JSONVariant, default=dict)

    assistant: Mapped[Assistant] = relationship(back_populates="tool_permissions")


# ---------------------------------------------------------------- conversations
class Conversation(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "conversations"

    tenant_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), index=True, nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id"), index=True, nullable=False)
    assistant_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("assistants.id", ondelete="SET NULL")
    )
    title: Mapped[str] = mapped_column(String(300), default="New conversation", nullable=False)
    status: Mapped[str] = mapped_column(String(20), default="active", nullable=False)
    # Incognito: nothing is learned from this conversation (no summaries, no
    # memory extraction, no title learning) — the chat itself still works.
    incognito: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    messages: Mapped[list["Message"]] = relationship(back_populates="conversation", cascade="all, delete-orphan")
    summaries: Mapped[list["ConversationSummary"]] = relationship(back_populates="conversation", cascade="all, delete-orphan")
    memories: Mapped[list["Memory"]] = relationship(back_populates="conversation", cascade="all, delete-orphan")


class Message(Base, UUIDPrimaryKeyMixin):
    __tablename__ = "messages"

    conversation_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("conversations.id", ondelete="CASCADE"), index=True, nullable=False
    )
    role: Mapped[str] = mapped_column(String(20), nullable=False)  # user|assistant|system
    content: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(20), default="completed", nullable=False)
    token_usage: Mapped[dict | None] = mapped_column(JSONVariant)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True, nullable=False)

    conversation: Mapped[Conversation] = relationship(back_populates="messages")


class ConversationConfiguration(Base, UUIDPrimaryKeyMixin):
    __tablename__ = "conversation_configurations"
    __table_args__ = (UniqueConstraint("conversation_id", "version", name="unique_conv_config_version"),)

    conversation_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("conversations.id", ondelete="CASCADE"), index=True, nullable=False
    )
    version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    configuration: Mapped[dict] = mapped_column(JSONVariant, nullable=False)
    created_by: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class Execution(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "executions"

    conversation_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("conversations.id", ondelete="CASCADE"), index=True, nullable=False
    )
    user_message_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("messages.id", ondelete="CASCADE"), nullable=False
    )
    status: Mapped[str] = mapped_column(String(20), default=ExecutionStatus.QUEUED, index=True, nullable=False)
    configuration_snapshot: Mapped[dict] = mapped_column(JSONVariant, nullable=False)
    agent_state: Mapped[dict | None] = mapped_column(JSONVariant)
    error_message: Mapped[str | None] = mapped_column(Text)
    token_usage: Mapped[dict | None] = mapped_column(JSONVariant)
    execution_metadata: Mapped[dict] = mapped_column(JSONVariant, default=dict)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    events: Mapped[list["ExecutionEvent"]] = relationship(back_populates="execution", cascade="all, delete-orphan")
    sources: Mapped[list["ExecutionSource"]] = relationship(back_populates="execution", cascade="all, delete-orphan")


class ExecutionEvent(Base, UUIDPrimaryKeyMixin):
    __tablename__ = "execution_events"
    __table_args__ = (Index("ix_event_exec_seq", "execution_id", "sequence_number"),)

    execution_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("executions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    sequence_number: Mapped[int] = mapped_column(Integer, nullable=False)
    event_type: Mapped[str] = mapped_column(String(60), nullable=False)
    payload: Mapped[dict] = mapped_column(JSONVariant, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    execution: Mapped[Execution] = relationship(back_populates="events")


class ExecutionSource(Base, UUIDPrimaryKeyMixin):
    __tablename__ = "execution_sources"

    execution_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("executions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    document_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), index=True, nullable=False)
    chunk_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), index=True, nullable=False)
    retrieval_score: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    rerank_score: Mapped[float | None] = mapped_column(Float)
    source_metadata: Mapped[dict] = mapped_column(JSONVariant, default=dict)

    execution: Mapped[Execution] = relationship(back_populates="sources")


# ---------------------------------------------------------------- context management
class ConversationSummary(Base, UUIDPrimaryKeyMixin):
    """Hierarchical rolling summary of a conversation (memory buffer + summary pattern).

    One row per conversation holds the LATEST merged summary plus the number of
    source messages already folded into it; older summaries are superseded
    (re-summarized into the new one) rather than accumulated.
    """

    __tablename__ = "conversation_summaries"
    __table_args__ = (UniqueConstraint("conversation_id", name="unique_conversation_summary"),)

    conversation_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("conversations.id", ondelete="CASCADE"), index=True, nullable=False,
    )
    content: Mapped[str] = mapped_column(Text, nullable=False)
    summarized_message_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)

    conversation: Mapped[Conversation] = relationship(back_populates="summaries")


class Memory(Base, UUIDPrimaryKeyMixin):
    """A durable fact extracted from a conversation (per user, tenant-scoped).

    Users can view, search, edit and delete their memories explicitly.
    """

    __tablename__ = "memories"
    __table_args__ = (Index("ix_memory_user_time", "user_id", "created_at"),)

    tenant_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), index=True, nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), index=True, nullable=False)
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("conversations.id", ondelete="SET NULL"),
    )
    content: Mapped[str] = mapped_column(Text, nullable=False)
    source: Mapped[str] = mapped_column(String(40), default="extracted", nullable=False)  # extracted|manual
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)

    conversation: Mapped[Conversation | None] = relationship(back_populates="memories")


# ---------------------------------------------------------------- tools & audit
class Tool(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "tools"

    name: Mapped[str] = mapped_column(String(120), unique=True, nullable=False)  # machine id e.g. web_search
    description: Mapped[str | None] = mapped_column(Text)
    tool_type: Mapped[str] = mapped_column(String(40), default="mcp", nullable=False)
    server_name: Mapped[str] = mapped_column(String(120), default="nexus-mcp", nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    configuration: Mapped[dict] = mapped_column(JSONVariant, default=dict)


class AuditLog(Base, UUIDPrimaryKeyMixin):
    __tablename__ = "audit_logs"
    __table_args__ = (Index("ix_audit_tenant_time", "tenant_id", "created_at"),)

    tenant_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), index=True)
    actor_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), index=True)
    actor_email: Mapped[str | None] = mapped_column(String(320))
    action: Mapped[str] = mapped_column(String(120), nullable=False)
    resource_type: Mapped[str | None] = mapped_column(String(50))
    resource_id: Mapped[str | None] = mapped_column(String(80))
    metadata_json: Mapped[dict] = mapped_column("metadata", JSONVariant, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


# ---------------------------------------------------------------- usage & evaluation
class UsageRecord(Base, UUIDPrimaryKeyMixin):
    __tablename__ = "usage_records"
    __table_args__ = (Index("ix_usage_tenant_day", "tenant_id", "date"),)

    tenant_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), index=True, nullable=False)
    user_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), index=True)
    execution_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), index=True)
    model: Mapped[str | None] = mapped_column(String(200))
    prompt_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    completion_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    date: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    metadata_json: Mapped[dict] = mapped_column("metadata", JSONVariant, default=dict)


class EvaluationDataset(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "evaluation_datasets"

    name: Mapped[str] = mapped_column(String(200), unique=True, nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    questions: Mapped[list] = mapped_column(JSONVariant, default=list)  # [{id, question, expected_doc, keywords, expected_answer}]
    created_by: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id"))


class EvaluationRun(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "evaluation_runs"

    dataset_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("evaluation_datasets.id", ondelete="CASCADE"), index=True, nullable=False
    )
    knowledge_base_ids: Mapped[list] = mapped_column(JSONVariant, default=list)
    mode: Mapped[str] = mapped_column(String(20), default="hybrid", nullable=False)
    top_k: Mapped[int] = mapped_column(Integer, default=10, nullable=False)
    status: Mapped[str] = mapped_column(String(20), default="completed", nullable=False)
    results: Mapped[dict] = mapped_column(JSONVariant, default=dict)
    created_by: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id"))
