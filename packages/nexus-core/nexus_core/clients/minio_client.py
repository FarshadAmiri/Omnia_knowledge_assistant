"""MinIO (S3-compatible) object storage client using aioboto3."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import aioboto3
from botocore.config import Config as BotoConfig

from nexus_core.config import get_settings

_session: aioboto3.Session | None = None


def _get_session() -> aioboto3.Session:
    global _session
    if _session is None:
        settings = get_settings()
        _session = aioboto3.Session(
            aws_access_key_id=settings.minio_access_key,
            aws_secret_access_key=settings.minio_secret_key,
            region_name="us-east-1",
        )
    return _session


def _client_kwargs() -> dict[str, Any]:
    settings = get_settings()
    scheme = "https" if settings.minio_secure else "http"
    return {
        "endpoint_url": f"{scheme}://{settings.minio_endpoint}",
        "config": BotoConfig(signature_version="s3v4", retries={"max_attempts": 3}),
        "verify": settings.minio_secure,
    }


async def ensure_bucket() -> None:
    settings = get_settings()
    async with _get_session().client("s3", **_client_kwargs()) as s3:
        try:
            await s3.head_bucket(Bucket=settings.minio_bucket)
        except Exception:
            await s3.create_bucket(Bucket=settings.minio_bucket)


async def upload_bytes(key: str, data: bytes, content_type: str = "application/octet-stream") -> None:
    settings = get_settings()
    async with _get_session().client("s3", **_client_kwargs()) as s3:
        await s3.put_object(Bucket=settings.minio_bucket, Key=key, Body=data, ContentType=content_type)


async def download_bytes(key: str) -> bytes:
    settings = get_settings()
    async with _get_session().client("s3", **_client_kwargs()) as s3:
        response = await s3.get_object(Bucket=settings.minio_bucket, Key=key)
        async with response["Body"] as stream:
            return await stream.read()


async def delete_object(key: str) -> None:
    settings = get_settings()
    async with _get_session().client("s3", **_client_kwargs()) as s3:
        await s3.delete_object(Bucket=settings.minio_bucket, Key=key)


async def presigned_get_url(key: str, expires: timedelta = timedelta(minutes=15)) -> str:
    settings = get_settings()
    async with _get_session().client("s3", **_client_kwargs()) as s3:
        return await s3.generate_presigned_url(
            "get_object",
            Params={"Bucket": settings.minio_bucket, "Key": key},
            ExpiresIn=int(expires.total_seconds()),
        )
