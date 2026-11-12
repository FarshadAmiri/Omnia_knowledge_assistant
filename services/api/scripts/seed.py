"""Seed script: platform admin, demo org/team/users, profiles, tools, demo KB + docs.

Run inside the api container after startup:
    docker compose exec api python -m scripts.seed

Safe to re-run (idempotent upserts). Document ingestion is dispatched to the
queue and completes asynchronously once the embedding endpoint is reachable.
"""

from __future__ import annotations

import asyncio
import os
import uuid
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import select

from nexus_core.clients import minio_client
from nexus_core.clients import rabbitmq as mq
from nexus_core.clients.rabbitmq import RK_INGEST
from nexus_core.config import get_settings
from nexus_core.db import models
from nexus_core.db.session import get_sessionmaker, init_engine
from nexus_core.logging import get_logger, setup_logging
from nexus_core.security import hash_password

log = get_logger(__name__)

SAMPLE_DOCS_DIR = Path("/app/sample_docs")
FALLBACK_DOCS_DIR = Path(__file__).resolve().parents[3] / "evaluation" / "datasets" / "sample_docs"

TOOLS = [
    ("web_search", "Search the public web for current information"),
    ("web_fetch", "Fetch a public web page (SSRF-protected)"),
    ("calculator", "Evaluate mathematical expressions"),
    ("datetime_now", "Current date and time"),
    ("kb_search", "Search authorized internal knowledge bases"),
    ("spreadsheet_analysis", "Answer questions over uploaded CSV/XLSX documents"),
]


async def get_or_create_user(session, email: str, password: str, full_name: str, is_admin: bool = False):
    user = (await session.scalars(select(models.User).where(models.User.email == email))).first()
    if user is None:
        user = models.User(email=email, password_hash=hash_password(password), full_name=full_name,
                           is_platform_admin=is_admin)
        session.add(user)
        await session.flush()
        log.info("created user", extra={"email": email})
    return user


async def get_or_create_org(session, slug: str, name: str, org_type: str = "organization"):
    org = (await session.scalars(select(models.Organization).where(models.Organization.slug == slug))).first()
    if org is None:
        org = models.Organization(name=name, slug=slug, type=org_type)
        session.add(org)
        await session.flush()
    return org


async def seed() -> None:
    settings = get_settings()
    setup_logging(settings.log_level)
    log.info("seeding nexus demo data")

    init_engine(settings.database_url)
    sessionmaker = get_sessionmaker()
    await minio_client.ensure_bucket()
    try:
        await mq_connect(settings.rabbitmq_url)
        mq_available = True
    except Exception:
        mq_available = False

    async with sessionmaker() as session:
        # ---- platform admin -------------------------------------------------
        admin = await get_or_create_user(
            session, settings.platform_admin_email, settings.platform_admin_password,
            "Platform Admin", is_admin=True)

        # ---- demo organization ---------------------------------------------
        demo_org = await get_or_create_org(session, "aurora-demo", "Aurora Robotics (Demo)")
        memberships = (await session.scalars(select(models.OrganizationMember).where(
            models.OrganizationMember.organization_id == demo_org.id))).all()
        member_map = {m.user_id: m.role for m in memberships}

        async def ensure_member(user, role):
            if user.id not in member_map:
                session.add(models.OrganizationMember(organization_id=demo_org.id, user_id=user.id, role=role))
                member_map[user.id] = role

        await ensure_member(admin, "org_admin")
        alice = await get_or_create_user(session, "alice@nexus.dev", "demo-password-123", "Alice Kern")
        bob = await get_or_create_user(session, "bob@nexus.dev", "demo-password-123", "Bob Mendes")
        await ensure_member(alice, "kb_manager")
        await ensure_member(bob, "member")
        personal_a = await get_or_create_org(session, f"{alice.id}-personal", "Alice's Workspace", org_type="personal")
        if not (await session.scalars(select(models.OrganizationMember).where(
                models.OrganizationMember.organization_id == personal_a.id,
                models.OrganizationMember.user_id == alice.id))).first():
            session.add(models.OrganizationMember(organization_id=personal_a.id, user_id=alice.id, role="org_admin"))

        # team
        team = (await session.scalars(select(models.Team).where(
            models.Team.organization_id == demo_org.id, models.Team.name == "Field Service"))).first()
        if team is None:
            team = models.Team(organization_id=demo_org.id, name="Field Service",
                               description="Robot field service engineers")
            session.add(team)
            await session.flush()
        if not (await session.scalars(select(models.TeamMember).where(
                models.TeamMember.team_id == team.id, models.TeamMember.user_id == bob.id))).first():
            session.add(models.TeamMember(team_id=team.id, user_id=bob.id))

        # ---- profiles --------------------------------------------------------
        default_profile = (await session.scalars(select(models.EmbeddingProfile).where(
            models.EmbeddingProfile.is_default.is_(True)))).first()
        if default_profile is None:
            default_profile = models.EmbeddingProfile(
                name="default", model=settings.embedding_model, base_url=settings.embedding_base_url,
                dimensions=settings.embedding_dimensions, is_default=True)
            session.add(default_profile)
        if not (await session.scalars(select(models.ModelProfile).where(
                models.ModelProfile.name == "default"))).first():
            session.add(models.ModelProfile(name="default", model=settings.llm_model,
                                            base_url=settings.llm_base_url, is_default=True))
        if not (await session.scalars(select(models.RerankerProfile).where(
                models.RerankerProfile.name == "default"))).first():
            session.add(models.RerankerProfile(name="default", model=settings.reranker_model,
                                               base_url=settings.reranker_base_url or ""))

        # ---- tools registry ----------------------------------------------------
        for name, description in TOOLS:
            if not (await session.scalars(select(models.Tool).where(models.Tool.name == name))).first():
                session.add(models.Tool(name=name, description=description, tool_type="mcp",
                                        server_name="nexus-mcp", enabled=True))

        # ---- demo KB (organization visibility, owned by admin) ------------------
        kb = (await session.scalars(select(models.KnowledgeBase).where(
            models.KnowledgeBase.tenant_id == demo_org.id,
            models.KnowledgeBase.name == "Aurora Docs"))).first()
        if kb is None:
            kb = models.KnowledgeBase(
                tenant_id=demo_org.id, name="Aurora Docs",
                description="Handbook, product spec and field reports (demo corpus)",
                owner_id=admin.id, visibility="organization",
                embedding_profile_id=default_profile.id if default_profile else None,
                chunking={"strategy": "recursive", "chunk_size": 1000, "chunk_overlap": 150})
            session.add(kb)
            await session.flush()

        # private KB for Alice
        personal_kb = (await session.scalars(select(models.KnowledgeBase).where(
            models.KnowledgeBase.tenant_id == personal_a.id,
            models.KnowledgeBase.name == "Alice's Notes"))).first()
        if personal_kb is None:
            personal_kb = models.KnowledgeBase(
                tenant_id=personal_a.id, name="Alice's Notes", description="Private workspace KB",
                owner_id=alice.id, visibility="private",
                embedding_profile_id=default_profile.id if default_profile else None)
            session.add(personal_kb)
            await session.flush()

        # ---- demo assistant -------------------------------------------------------
        assistant = (await session.scalars(select(models.Assistant).where(
            models.Assistant.tenant_id == demo_org.id,
            models.Assistant.name == "Aurora Assistant"))).first()
        if assistant is None:
            from nexus_core.schemas.common import ConversationConfig

            assistant = models.Assistant(
                tenant_id=demo_org.id, name="Aurora Assistant",
                description="Answers questions from Aurora Docs",
                owner_id=admin.id, visibility="organization",
                system_prompt="You are the Aurora Robotics knowledge assistant. Ground every answer in the provided sources.",
                default_configuration=ConversationConfig().model_dump())
            session.add(assistant)
            await session.flush()
            session.add(models.AssistantKnowledgeBase(assistant_id=assistant.id, knowledge_base_id=kb.id))
            session.add(models.AssistantToolPermission(assistant_id=assistant.id, tool_id="calculator", enabled=True))
            session.add(models.AssistantToolPermission(assistant_id=assistant.id, tool_id="datetime_now", enabled=True))

        await session.commit()

        # ---- sample documents -------------------------------------------------
        docs_dir = SAMPLE_DOCS_DIR if SAMPLE_DOCS_DIR.exists() else FALLBACK_DOCS_DIR
        uploaded = 0
        if docs_dir.exists():
            for path in sorted(docs_dir.iterdir()):
                if path.suffix.lower() not in (".md", ".txt"):
                    continue
                existing = (await session.scalars(select(models.Document).where(
                    models.Document.knowledge_base_id == kb.id,
                    models.Document.filename == path.name))).first()
                if existing:
                    continue
                data = path.read_bytes()
                import hashlib

                key = f"{kb.tenant_id}/{kb.id}/seed/{path.name}"
                await minio_client.upload_bytes(key, data, content_type="text/markdown")
                document = models.Document(
                    knowledge_base_id=kb.id, tenant_id=kb.tenant_id, filename=path.name,
                    mime_type="text/markdown", file_size=len(data), storage_key=key,
                    checksum=hashlib.sha256(data).hexdigest(), status=models.DocumentStatus.PENDING,
                    uploaded_by=admin.id)
                session.add(document)
                await session.flush()
                job = models.IngestionJob(document_id=document.id, job_type="ingest",
                                          status=models.JobStatus.QUEUED)
                session.add(job)
                await session.flush()
                if mq_available:
                    try:
                        await mq.publish_job(RK_INGEST, {"document_id": str(document.id), "job_id": str(job.id)})
                    except Exception:
                        pass
                uploaded += 1
        await session.commit()

        # ---- evaluation dataset -------------------------------------------------
        dataset = (await session.scalars(select(models.EvaluationDataset).where(
            models.EvaluationDataset.name == "aurora-demo-qa"))).first()
        if dataset is None:
            questions = [
                {"id": "q1", "question": "How many vacation days do Aurora employees get?",
                 "expected_doc": "aurora_handbook.md", "keywords": ["25 days", "vacation"]},
                {"id": "q2", "question": "What is the maximum payload of the Atlas-7?",
                 "expected_doc": "atlas7_spec.md", "keywords": ["45 kg", "payload"]},
                {"id": "q3", "question": "What is the safe operating speed of Atlas-7 near humans?",
                 "expected_doc": "atlas7_spec.md", "keywords": ["0.8 m/s", "safe"]},
                {"id": "q4", "question": "What was the most common incident category in Q3?",
                 "expected_doc": "atlas7_q3_report.md", "keywords": ["gripper calibration drift", "31%"]},
                {"id": "q5", "question": "How often is the 3D scanner calibrated and why does APAC have lower uptime?",
                 "expected_doc": "atlas7_q3_report.md", "keywords": ["humidity", "scanner"]},
                {"id": "q6", "question": "Which WMS vendors does Atlas-7 integrate with?",
                 "expected_doc": "atlas7_spec.md", "keywords": ["LogiStar", "FlowHub", "CascadeWMS"]},
                {"id": "q7", "question": "What equipment can be expensed without pre-approval?",
                 "expected_doc": "aurora_handbook.md", "keywords": ["600", "expense"]},
                {"id": "q8", "question": "What are the Q3 recommendations about batteries?",
                 "expected_doc": "atlas7_q3_report.md", "keywords": ["battery", "cycle tracking"]},
            ]
            session.add(models.EvaluationDataset(
                name="aurora-demo-qa", description="Demo QA over the Aurora corpus (retrieval metrics)",
                questions=questions, created_by=admin.id))

        await session.commit()
        log.info("seed complete", extra={"docs_uploaded": uploaded, "mq_available": mq_available,
                                         "admin": settings.platform_admin_email})


if __name__ == "__main__":
    asyncio.run(seed())
