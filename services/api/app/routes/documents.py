"""Documents: upload, list, inspect, reprocess, delete, download."""

from __future__ import annotations

import hashlib
import json
import uuid

from fastapi import APIRouter, File, Form, UploadFile
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from sqlalchemy import func, select

from nexus_core.clients import minio_client
from nexus_core.clients import rust_service as rust
from nexus_core.config import get_settings
from nexus_core.db import models
from nexus_core.db.models import Permission
from nexus_core.schemas.common import ChunkingConfig
from nexus_core.security import AuthorizationService
from nexus_core.services.audit import audit

from app.deps import ApiError, PaginationDep, PrincipalDep, SessionDep
from app.serializers import chunk_dto, document_dto

router = APIRouter(prefix="/documents", tags=["documents"])

MIME_BY_EXT = {
    "pdf": "application/pdf", "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "txt": "text/plain", "md": "text/markdown", "csv": "text/csv",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "html": "text/html", "htm": "text/html", "zip": "application/zip",
}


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
    return out or None


async def _validate_and_fingerprint(filename: str, data: bytes) -> tuple[str, str]:
    """Returns (sha256, mime). Enforces size/extension rules via the Rust service
    with a Python fallback when it is disabled."""
    settings = get_settings()
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext not in settings.allowed_extension_list:
        raise ApiError(422, "validation_error", f"Extension .{ext} not allowed")
    max_bytes = settings.max_upload_size_mb * 1024 * 1024
    if len(data) > max_bytes:
        raise ApiError(413, "payload_too_large", f"File exceeds {settings.max_upload_size_mb} MB limit")
    if len(data) == 0:
        raise ApiError(422, "validation_error", "Empty file")

    checksum = hashlib.sha256(data).hexdigest()
    mime = MIME_BY_EXT.get(ext, "application/octet-stream")
    try:
        fp = await rust.fingerprint(filename, data)
        mime = fp.get("sniffed_mime") or mime
        if fp.get("extension_mismatch"):
            raise ApiError(422, "validation_error", "File content does not match its extension")
    except rust.RustServiceUnavailable:
        pass  # fallback: extension + size checks already applied above
    return checksum, mime


@router.post("/upload", status_code=201)
async def upload_document(
    principal: PrincipalDep,
    session: SessionDep,
    file: UploadFile = File(...),
    kb_id: str = Form(...),
    chunking: str | None = Form(default=None),
    origin: str | None = Form(default=None),
    doc_metadata: str | None = Form(default=None),
) -> dict:
    authz = AuthorizationService(session)
    kb = await session.get(models.KnowledgeBase, uuid.UUID(kb_id))
    if kb is None:
        raise ApiError(404, "not_found", "Knowledge base not found")
    await authz.assert_kb_access(principal, kb, Permission.UPLOAD)

    data = await file.read()
    filename = file.filename or "unnamed"
    chunk_cfg = ChunkingConfig()
    if chunking:
        try:
            chunk_cfg = ChunkingConfig(**json.loads(chunking))
        except Exception as exc:
            raise ApiError(422, "validation_error", f"Invalid chunking JSON: {exc}") from exc

    checksum, mime = await _validate_and_fingerprint(filename, data)

    key = f"{kb.tenant_id}/{kb.id}/{uuid.uuid4()}/{filename}"
    await minio_client.upload_bytes(key, data, content_type=mime)

    document = models.Document(
        knowledge_base_id=kb.id,
        tenant_id=kb.tenant_id,
        filename=filename,
        mime_type=mime,
        file_size=len(data),
        storage_key=key,
        checksum=checksum,
        status=models.DocumentStatus.PENDING,
        metadata_json={
            "chunking": chunk_cfg.model_dump(),
            "origin": origin or "upload",
            **({"doc_metadata": doc_meta} if (doc_meta := _parse_doc_metadata(doc_metadata)) else {}),
        },
        uploaded_by=principal.user_id,
    )
    session.add(document)
    await session.flush()
    job = models.IngestionJob(document_id=document.id, job_type="ingest", status=models.JobStatus.QUEUED)
    session.add(job)
    await session.commit()

    await audit(session, "document.uploaded", tenant_id=kb.tenant_id, actor_id=principal.user_id,
                actor_email=principal.email, resource_type="document", resource_id=document.id,
                metadata={"filename": filename, "size": len(data)})

    # Dispatch to ingestion worker
    try:
        from nexus_core.clients import publish_job, rabbitmq as mq
        from nexus_core.clients.rabbitmq import RK_INGEST

        await mq.publish_job(RK_INGEST, {"document_id": str(document.id), "job_id": str(job.id)})
    except Exception:
        job.status = models.JobStatus.FAILED
        job.error_message = "Queue unavailable — use reprocess"
        document.status = models.DocumentStatus.FAILED
        await session.commit()
        raise ApiError(503, "service_unavailable", "Ingestion queue unavailable")

    return document_dto(document, job)


@router.get("")
async def list_documents(pagination: PaginationDep, principal: PrincipalDep, session: SessionDep,
                         kb_id: str | None = None, status: str | None = None, q: str | None = None) -> dict:
    query = select(models.Document).order_by(models.Document.updated_at.desc())
    count_query = select(func.count()).select_from(models.Document)
    if kb_id:
        kb = await session.get(models.KnowledgeBase, uuid.UUID(kb_id))
        if kb is None:
            raise ApiError(404, "not_found", "Knowledge base not found")
        await AuthorizationService(session).assert_kb_access(principal, kb, Permission.READ)
        query = query.where(models.Document.knowledge_base_id == kb.id)
        count_query = count_query.where(models.Document.knowledge_base_id == kb.id)
    else:
        # restrict to KBs the user can read
        authz = AuthorizationService(session)
        visible: list[uuid.UUID] = []
        for tenant_id in principal.memberships:
            granted = await authz.authorized_knowledge_bases(principal, tenant_id, Permission.READ)
            visible.extend(granted.keys())
        query = query.where(models.Document.knowledge_base_id.in_(visible or [uuid.uuid4()]))
        count_query = count_query.where(models.Document.knowledge_base_id.in_(visible or [uuid.uuid4()]))
    if status:
        query = query.where(models.Document.status == status)
        count_query = count_query.where(models.Document.status == status)
    if q:
        query = query.where(models.Document.filename.ilike(f"%{q}%"))
        count_query = count_query.where(models.Document.filename.ilike(f"%{q}%"))

    total = await session.scalar(count_query)
    docs = (await session.scalars(query.offset(pagination.offset).limit(pagination.page_size))).all()

    # latest job per document
    jobs: dict[uuid.UUID, models.IngestionJob] = {}
    if docs:
        job_rows = (
            await session.scalars(
                select(models.IngestionJob)
                .where(models.IngestionJob.document_id.in_([d.id for d in docs]))
                .order_by(models.IngestionJob.created_at.desc())
            )
        ).all()
        for job in job_rows:
            jobs.setdefault(job.document_id, job)
    return {
        "items": [document_dto(d, jobs.get(d.id)) for d in docs],
        "total": total, "page": pagination.page, "page_size": pagination.page_size,
    }


@router.get("/{document_id}")
async def get_document(document_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> dict:
    document = await session.get(models.Document, document_id)
    if document is None:
        raise ApiError(404, "not_found", "Document not found")
    kb = await session.get(models.KnowledgeBase, document.knowledge_base_id)
    await AuthorizationService(session).assert_kb_access(principal, kb, Permission.READ)
    job = (
        await session.scalars(
            select(models.IngestionJob)
            .where(models.IngestionJob.document_id == document_id)
            .order_by(models.IngestionJob.created_at.desc())
            .limit(1)
        )
    ).first()
    return document_dto(document, job)


@router.delete("/{document_id}", status_code=204)
async def delete_document(document_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> None:
    document = await session.get(models.Document, document_id)
    if document is None:
        raise ApiError(404, "not_found", "Document not found")
    kb = await session.get(models.KnowledgeBase, document.knowledge_base_id)
    authz = AuthorizationService(session)
    await authz.assert_kb_access(principal, kb, Permission.DELETE)

    if kb.embedding_profile_id:
        try:
            from nexus_core.clients import qdrant_client

            await qdrant_client.delete_document_points(kb.embedding_profile_id, str(document.id))
        except Exception:
            pass
    try:
        await minio_client.delete_object(document.storage_key)
    except Exception:
        pass
    await session.delete(document)
    await session.commit()
    # Invalidate semantic-cache entries for this tenant (knowledge changed)
    try:
        from nexus_core.services.semantic_cache import SemanticCache

        await SemanticCache(document.tenant_id, model="*").bump_version()
    except Exception:
        pass
    await audit(session, "document.deleted", tenant_id=document.tenant_id, actor_id=principal.user_id,
                actor_email=principal.email, resource_type="document", resource_id=document_id)


@router.post("/{document_id}/reprocess", status_code=201)
async def reprocess_document(document_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> dict:
    document = await session.get(models.Document, document_id)
    if document is None:
        raise ApiError(404, "not_found", "Document not found")
    kb = await session.get(models.KnowledgeBase, document.knowledge_base_id)
    await AuthorizationService(session).assert_kb_access(principal, kb, Permission.UPLOAD)
    job = models.IngestionJob(document_id=document.id, job_type="reindex", status=models.JobStatus.QUEUED)
    session.add(job)
    document.status = models.DocumentStatus.PENDING
    await session.commit()
    try:
        from nexus_core.clients.rabbitmq import RK_INGEST, publish_job

        await publish_job(RK_INGEST, {"document_id": str(document.id), "job_id": str(job.id)})
    except Exception as exc:
        raise ApiError(503, "service_unavailable", "Ingestion queue unavailable") from exc
    return {"id": str(job.id), "status": job.status, "progress": 0, "error_message": None}


class ReplaceResponse(BaseModel):
    document: dict


@router.post("/{document_id}/replace", status_code=201)
async def replace_document(document_id: uuid.UUID, principal: PrincipalDep, session: SessionDep,
                           file: UploadFile = File(...)) -> dict:
    """Incremental indexing: upload a new file version for an existing document.

    Creates document_version N+1, replaces the stored object and re-queues
    ingestion (old vectors/chunks are removed by the pipeline before re-index).
    """
    document = await session.get(models.Document, document_id)
    if document is None:
        raise ApiError(404, "not_found", "Document not found")
    kb = await session.get(models.KnowledgeBase, document.knowledge_base_id)
    authz = AuthorizationService(session)
    await authz.assert_kb_access(principal, kb, Permission.UPLOAD)

    data = await file.read()
    filename = file.filename or document.filename
    checksum, mime = await _validate_and_fingerprint(filename, data)

    key = f"{document.tenant_id}/{document.knowledge_base_id}/{document.id}/v{document.current_version + 1}/{filename}"
    await minio_client.upload_bytes(key, data, content_type=mime)

    document.filename = filename
    document.mime_type = mime
    document.file_size = len(data)
    document.storage_key = key
    document.checksum = checksum
    document.current_version += 1
    document.status = models.DocumentStatus.PENDING
    document.error_message = None
    job = models.IngestionJob(document_id=document.id, job_type="ingest", status=models.JobStatus.QUEUED)
    session.add(job)
    await session.commit()

    await audit(session, "document.replaced", tenant_id=document.tenant_id, actor_id=principal.user_id,
                actor_email=principal.email, resource_type="document", resource_id=document.id,
                metadata={"version": document.current_version, "filename": filename})

    try:
        from nexus_core.clients.rabbitmq import RK_INGEST, publish_job

        await publish_job(RK_INGEST, {"document_id": str(document.id), "job_id": str(job.id)})
    except Exception as exc:
        raise ApiError(503, "service_unavailable", "Ingestion queue unavailable") from exc
    return {"document": document_dto(document, job)}


@router.get("/{document_id}/versions")
async def list_versions(document_id: uuid.UUID, principal: PrincipalDep, session: SessionDep) -> list[dict]:
    document = await session.get(models.Document, document_id)
    if document is None:
        raise ApiError(404, "not_found", "Document not found")
    kb = await session.get(models.KnowledgeBase, document.knowledge_base_id)
    await AuthorizationService(session).assert_kb_access(principal, kb, Permission.READ)
    versions = (await session.scalars(
        select(models.DocumentVersion).where(models.DocumentVersion.document_id == document_id)
        .order_by(models.DocumentVersion.version_number.desc()))).all()
    return [{
        "id": str(v.id), "version_number": v.version_number, "storage_key": v.storage_key,
        "checksum": v.checksum, "processing_status": v.processing_status, "created_at": v.created_at.isoformat(),
    } for v in versions]


@router.get("/{document_id}/chunks")
async def list_chunks(document_id: uuid.UUID, pagination: PaginationDep, principal: PrincipalDep,
                      session: SessionDep) -> dict:
    document = await session.get(models.Document, document_id)
    if document is None:
        raise ApiError(404, "not_found", "Document not found")
    kb = await session.get(models.KnowledgeBase, document.knowledge_base_id)
    await AuthorizationService(session).assert_kb_access(principal, kb, Permission.READ)
    total = await session.scalar(select(func.count()).where(models.DocumentChunk.document_id == document_id))
    chunks = (await session.scalars(
        select(models.DocumentChunk).where(models.DocumentChunk.document_id == document_id)
        .order_by(models.DocumentChunk.chunk_index)
        .offset(pagination.offset).limit(pagination.page_size))).all()
    return {"items": [chunk_dto(c) for c in chunks], "total": total,
            "page": pagination.page, "page_size": pagination.page_size}


@router.get("/{document_id}/download")
async def download_document(document_id: uuid.UUID, principal: PrincipalDep, session: SessionDep):
    document = await session.get(models.Document, document_id)
    if document is None:
        raise ApiError(404, "not_found", "Document not found")
    kb = await session.get(models.KnowledgeBase, document.knowledge_base_id)
    await AuthorizationService(session).assert_kb_access(principal, kb, Permission.READ)
    url = await minio_client.presigned_get_url(document.storage_key)
    return RedirectResponse(url, status_code=302)
