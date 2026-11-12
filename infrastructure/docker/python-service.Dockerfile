# Generic Python service image for NEXUS.
# Args:
#   SERVICE_PATH   — e.g. services/api
#   EXTRA_INSTALL  — nexus-core extra to install (e.g. "parsing")
#   PIP_EXTRAS     — space-separated extra deps for agent-runtime/mcp images
FROM python:3.12-slim AS base

# PIP_INDEX_URL: override in .env for networks where pypi.org is unreachable,
# e.g. https://pypi.tuna.tsinghua.edu.cn/simple
ARG PIP_INDEX_URL=https://pypi.org/simple

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_INDEX_URL=${PIP_INDEX_URL} \
    PIP_DEFAULT_TIMEOUT=120 \
    PIP_RETRIES=10

WORKDIR /app

# NOTE: no apt-get packages are required — all Python dependencies publish
# prebuilt manylinux wheels for 3.12 (network-restricted environments often
# block debian repos; avoiding apt keeps builds reproducible everywhere).

ARG SERVICE_PATH
ARG EXTRA_INSTALL=""
ARG PIP_EXTRAS=""

# Shared core first (better layer caching)
COPY packages/nexus-core /app/packages/nexus-core
RUN if [ -n "$EXTRA_INSTALL" ]; then \
        pip install "./packages/nexus-core[$EXTRA_INSTALL]" ; \
    else \
        pip install "./packages/nexus-core" ; \
    fi

# Optional extras (langgraph / pydantic-ai / crewai / mcp)
RUN if [ -n "$PIP_EXTRAS" ]; then \
        for extra in $PIP_EXTRAS; do \
            pip install "$extra" || exit 1; \
        done; \
    fi

# Service itself
COPY ${SERVICE_PATH} /app/service
RUN pip install ./service

# Demo corpus for scripts/seed.py (small markdown docs)
COPY evaluation/datasets/sample_docs /app/sample_docs

# Docling backend (optional, heavy) — installed only when requested via build arg
ARG WITH_DOCLING="false"
RUN if [ "$WITH_DOCLING" = "true" ]; then pip install "docling>=2.5"; fi

RUN useradd --create-home --uid 10001 nexus
USER nexus

EXPOSE 8000
