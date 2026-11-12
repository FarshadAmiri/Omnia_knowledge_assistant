"""Ingestion worker entrypoint: consumes RabbitMQ ingestion jobs.

Job payload: {"document_id": str, "job_id": str}
Flow: load document → if zip and rust approves: expand into child documents
(re-queued) → else run the IngestionPipeline (parse→chunk→embed→index).
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import sys

from sqlalchemy import select

from nexus_core.clients import minio_client
from nexus_core.clients import rabbitmq as mq
from nexus_core.clients.redis_client import init_redis
from nexus_core.config import get_settings
from nexus_core.db import models
from nexus_core.db.session import get_sessionmaker, init_engine
from nexus_core.ingestion.pipeline import IngestionPipeline
from nexus_core.logging import get_logger, setup_logging

from ingestion_worker.archive import ArchiveRejected, expand_archive

log = get_logger(__name__)

MIME_BY_EXT = {
    "pdf": "application/pdf", "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "txt": "text/plain", "md": "text/markdown", "csv": "text/csv",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "html": "text/html", "htm": "text/html",
}


async def handle_ingest_job(payload: dict) -> None:
    document_id = payload["document_id"]
    job_id = payload["job_id"]
    settings = get_settings()
    sessionmaker = get_sessionmaker()

    async with sessionmaker() as session:
        document = await session.get(models.Document, document_id)
        if document is None:
            log.error("document not found for job", extra={"document_id": document_id})
            return

        # --- Archive expansion -------------------------------------------
        if document.filename.lower().endswith(".zip"):
            job = await session.get(models.IngestionJob, job_id)
            try:
                data = await minio_client.download_bytes(document.storage_key)
                entries = await expand_archive(data, document.filename)
            except ArchiveRejected as exc:
                document.status = models.DocumentStatus.FAILED
                document.error_message = str(exc)
                job.status = models.JobStatus.FAILED
                job.error_message = str(exc)
                await session.commit()
                return
            except Exception as exc:
                log.exception("archive expansion failed")
                document.status = models.DocumentStatus.FAILED
                document.error_message = str(exc)[:500]
                job.status = models.JobStatus.FAILED
                job.error_message = str(exc)[:500]
                await session.commit()
                return

            allowed = settings.allowed_extension_list
            created = 0
            for entry in entries:
                ext = entry.filename.rsplit(".", 1)[-1].lower()
                if ext not in allowed or not entry.data:
                    continue
                key = f"{document.tenant_id}/{document.knowledge_base_id}/{document.id}/{entry.filename.split('/')[-1]}"
                await minio_client.upload_bytes(key, entry.data, content_type=MIME_BY_EXT.get(ext, "application/octet-stream"))
                child = models.Document(
                    knowledge_base_id=document.knowledge_base_id,
                    tenant_id=document.tenant_id,
                    filename=entry.filename.split("/")[-1],
                    mime_type=MIME_BY_EXT.get(ext, "application/octet-stream"),
                    file_size=len(entry.data),
                    storage_key=key,
                    status=models.DocumentStatus.PENDING,
                    metadata_json={"parent_document_id": str(document.id), "source_archive": document.filename},
                    uploaded_by=document.uploaded_by,
                )
                session.add(child)
                await session.flush()
                child_job = models.IngestionJob(document_id=child.id, job_type="ingest",
                                                status=models.JobStatus.QUEUED)
                session.add(child_job)
                await session.flush()
                await mq.publish_job(mq.RK_INGEST, {"document_id": str(child.id), "job_id": str(child_job.id)})
                created += 1
            document.status = models.DocumentStatus.INDEXED
            document.metadata_json = {**(document.metadata_json or {}), "archive": True, "children": created}
            job.status = models.JobStatus.COMPLETED
            job.progress = 100
            await session.commit()
            log.info("archive expanded", extra={"document_id": document_id, "children": created})
            return

        # --- Regular document --------------------------------------------
        pipeline = IngestionPipeline(session)
        await pipeline.run(document_id, job_id)


async def main() -> None:
    settings = get_settings()
    setup_logging(settings.log_level)
    log.info("starting ingestion-worker")

    init_engine(settings.database_url)
    init_redis(settings.redis_url)
    from nexus_core.clients.qdrant_client import init_qdrant

    init_qdrant()
    await minio_client.ensure_bucket()
    await mq.connect(settings.rabbitmq_url)

    stop = asyncio.Event()

    async def consumer_loop() -> None:
        while not stop.is_set():
            try:
                await mq.consume(mq.QUEUE_INGESTION, handle_ingest_job)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("consumer crashed — restarting in 5s")
                await asyncio.sleep(5)
                await mq.connect(settings.rabbitmq_url)

    task = asyncio.create_task(consumer_loop())
    with contextlib.suppress(KeyboardInterrupt):
        await stop.wait()
    task.cancel()


if __name__ == "__main__":
    if sys.platform == "win32" and os.environ.get("PYTHONASYNCIODEBUG"):
        asyncio.run(main(), debug=True)
    else:
        asyncio.run(main())
