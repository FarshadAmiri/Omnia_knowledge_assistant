"""Document ingestion pipeline orchestration (used by the ingestion worker).

parse → chunk → persist chunk rows → embed → index into Qdrant → update status.

Progress is written back to the ingestion_jobs row so the UI can track it,
and each state transition updates the document row for list views.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from nexus_core.clients import embeddings_client, minio_client, qdrant_client
from nexus_core.db import models
from nexus_core.ingestion.chunking import chunk_pages
from nexus_core.ingestion.parsers import ParseError, parse_document
from nexus_core.logging import get_logger

log = get_logger(__name__)


class IngestionPipeline:
    def __init__(self, session: AsyncSession):
        self.session = session

    async def _set_job(self, job_id: uuid.UUID, *, status: str | None = None, progress: int | None = None,
                       error: str | None = None, started: bool = False, completed: bool = False,
                       failed: bool = False) -> None:
        values: dict = {}
        if status is not None:
            values["status"] = status
        if progress is not None:
            values["progress"] = progress
        if error is not None:
            values["error_message"] = error
        if started:
            values["started_at"] = datetime.now(UTC)
        if completed:
            values["completed_at"] = datetime.now(UTC)
            values["status"] = models.JobStatus.COMPLETED
        if failed:
            values["completed_at"] = datetime.now(UTC)
            values["status"] = models.JobStatus.FAILED
        await self.session.execute(update(models.IngestionJob).where(models.IngestionJob.id == job_id).values(**values))
        await self.session.commit()

    async def _set_document(self, document_id: uuid.UUID, *, status: str | None = None, error: str | None = None) -> None:
        values: dict = {}
        if status is not None:
            values["status"] = status
        if error is not None:
            values["error_message"] = error
        if error is None and status is not None:
            values["error_message"] = None
        await self.session.execute(update(models.Document).where(models.Document.id == document_id).values(**values))
        await self.session.commit()

    async def run(self, document_id: uuid.UUID, job_id: uuid.UUID) -> bool:
        """Process one document. Returns True on success."""
        document = await self.session.get(models.Document, document_id)
        job = await self.session.get(models.IngestionJob, job_id)
        if document is None or job is None:
            log.error("ingestion job/document missing", extra={"document_id": str(document_id)})
            return False

        kb = await self.session.get(models.KnowledgeBase, document.knowledge_base_id)
        if kb is None:
            await self._fail(document, job, "Knowledge base vanished")
            return False

        await self._set_job(job_id, status=models.JobStatus.RUNNING, started=True)
        await self._set_document(document_id, status=models.DocumentStatus.PROCESSING)

        try:
            # 1. Download ----------------------------------------------------
            data = await minio_client.download_bytes(document.storage_key)
            await self._set_job(job_id, progress=10)

            # 2. Parse -------------------------------------------------------
            pages = parse_document(document.filename, data, document.mime_type)
            await self._set_job(job_id, progress=30)

            # 3. Chunk -------------------------------------------------------
            chunk_cfg = (kb.chunking or {})
            chunks = chunk_pages(
                pages,
                strategy=chunk_cfg.get("strategy", "recursive"),
                chunk_size=int(chunk_cfg.get("chunk_size", 1000)),
                chunk_overlap=int(chunk_cfg.get("chunk_overlap", 150)),
            )
            if not chunks:
                raise ParseError("No chunks produced")
            await self._set_job(job_id, progress=45)

            # 4. Replace previous chunk rows + vectors -----------------------
            old_profile_id = kb.embedding_profile_id
            await self.session.execute(delete(models.DocumentChunk).where(models.DocumentChunk.document_id == document_id))
            if old_profile_id:
                await qdrant_client.delete_document_points(old_profile_id, str(document_id))
            await self.session.commit()

            version = models.DocumentVersion(
                document_id=document_id,
                version_number=document.current_version,
                storage_key=document.storage_key,
                checksum=document.checksum,
                processing_status=models.DocumentStatus.PROCESSING,
            )
            self.session.add(version)
            await self.session.flush()

            chunk_rows: list[models.DocumentChunk] = []
            for chunk in chunks:
                chunk_rows.append(
                    models.DocumentChunk(
                        document_id=document_id,
                        document_version_id=version.id,
                        chunk_index=chunk.chunk_index,
                        page_number=chunk.page_number,
                        heading=chunk.heading,
                        content=chunk.content,
                        token_count=max(1, len(chunk.content) // 4),
                        metadata_json=chunk.metadata,
                    )
                )
            self.session.add_all(chunk_rows)
            await self.session.commit()
            await self._set_job(job_id, progress=55)

            # 5. Embed -------------------------------------------------------
            profile_id = kb.embedding_profile_id
            if profile_id is None:
                profile = (
                    await self.session.scalars(
                        select(models.EmbeddingProfile).where(models.EmbeddingProfile.is_default.is_(True))
                    )
                ).first()
                if profile is None:
                    raise RuntimeError("No embedding profile configured (seed default profiles first)")
                profile_id = profile.id
                kb.embedding_profile_id = profile_id
                await self.session.commit()

            await qdrant_client.ensure_collection(profile_id)
            contents = [c.content for c in chunk_rows]
            vectors: list[list[float]] = []
            for i in range(0, len(contents), 64):
                vectors.extend(await embeddings_client.embed_texts(contents[i : i + 64]))
                await self._set_job(job_id, progress=55 + int(25 * (i + 64) / max(1, len(contents))))

            # 6. Index -------------------------------------------------------
            points = []
            for row, vector in zip(chunk_rows, vectors, strict=True):
                payload = {
                    "tenant_id": str(document.tenant_id),
                    "knowledge_base_id": str(document.knowledge_base_id),
                    "document_id": str(document_id),
                    "chunk_id": str(row.id),
                    "document_filename": document.filename,
                    # Integrity: identity/search keys are document_id + chunk_id
                    # (UUIDs) — filenames are display-only and MAY repeat. The
                    # checksum lets duplicate names be told apart everywhere.
                    "document_checksum": document.checksum,
                    "uploaded_at": document.created_at.isoformat() if document.created_at else None,
                    "uploaded_via": (document.metadata_json or {}).get("origin", "upload"),
                    "doc_metadata": (document.metadata_json or {}).get("doc_metadata", {}),
                    "chunk_index": row.chunk_index,
                    "page_number": row.page_number,
                    "heading": row.heading,
                    "visibility": kb.visibility,
                    "document_version": document.current_version,
                    "content": row.content,
                    "language": (document.metadata_json or {}).get("language", "en"),
                }
                sparse = qdrant_client.build_sparse_map(row.content)
                points.append((str(row.id), vector, payload, sparse))
            await qdrant_client.upsert_chunks(profile_id, points)
            await self._set_job(job_id, progress=95)

            # 7. Done --------------------------------------------------------
            await self._set_document(document_id, status=models.DocumentStatus.INDEXED)
            version.processing_status = models.DocumentStatus.INDEXED
            await self.session.commit()
            await self._set_job(job_id, completed=True)
            # Invalidate semantic-cache entries for this tenant (knowledge changed)
            try:
                from nexus_core.services.semantic_cache import SemanticCache

                await SemanticCache(document.tenant_id, model="*").bump_version()
            except Exception:
                pass
            log.info("document ingested", extra={"document_id": str(document_id), "chunks": len(points)})
            return True

        except Exception as exc:
            log.exception("ingestion failed", extra={"document_id": str(document_id)})
            await self._fail(document, job, str(exc))
            return False

    async def _fail(self, document: models.Document, job: models.IngestionJob, message: str) -> None:
        await self._set_document(document.id, status=models.DocumentStatus.FAILED, error=message[:2000])
        await self._set_job(job.id, failed=True, error=message[:2000])
