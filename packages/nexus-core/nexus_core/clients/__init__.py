"""Infrastructure clients: redis, rabbitmq, minio(S3), qdrant, llm, embeddings, reranker, rust."""

from nexus_core.clients.embeddings_client import embed_query, embed_texts
from nexus_core.clients.llm_client import ChatResult, chat_completion, get_llm_client, model_health, stream_chat
from nexus_core.clients.minio_client import (
    delete_object,
    download_bytes,
    ensure_bucket,
    presigned_get_url,
    upload_bytes,
)
from nexus_core.clients.rabbitmq import connect as mq_connect
from nexus_core.clients.rabbitmq import close as mq_close
from nexus_core.clients.rabbitmq import consume as mq_consume
from nexus_core.clients.rabbitmq import publish_job
from nexus_core.clients.redis_client import ExecutionEventStream, RateLimiter, close_redis, get_redis, init_redis
from nexus_core.clients.reranker_client import rerank

__all__ = [
    "embed_query",
    "embed_texts",
    "ChatResult",
    "chat_completion",
    "get_llm_client",
    "model_health",
    "stream_chat",
    "delete_object",
    "download_bytes",
    "ensure_bucket",
    "presigned_get_url",
    "upload_bytes",
    "mq_connect",
    "mq_close",
    "mq_consume",
    "publish_job",
    "ExecutionEventStream",
    "RateLimiter",
    "close_redis",
    "get_redis",
    "init_redis",
    "rerank",
]
