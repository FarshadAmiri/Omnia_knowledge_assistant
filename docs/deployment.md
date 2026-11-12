# NEXUS Deployment Guide

## Prerequisites

- Docker + Docker Compose v2
- An OpenAI-compatible **LLM server reachable from the Docker host** (vLLM recommended).
  It intentionally stays outside Compose.
- ~6 GB free RAM for the full stack; ~10 GB disk for images/volumes.

## 1. Configure

```bash
cp .env.example .env
```

Minimum edits:

| Variable | Notes |
|---|---|
| `SECRET_KEY`, `INTERNAL_SECRET` | generate 32+ byte random values |
| `LLM_BASE_URL` | e.g. `http://host.docker.internal:8000/v1` for vLLM on the host |
| `LLM_MODEL` | must match the model served by your endpoint |
| `EMBEDDING_BASE_URL`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS` | independent service — do not reuse the chat LLM's values |
| `PIP_INDEX_URL` | if pypi.org is unreachable on your network (build-time), set a mirror e.g. `https://pypi.tuna.tsinghua.edu.cn/simple` |

**Connecting to vLLM on the host:** `host.docker.internal` works out of the box on Docker
Desktop (macOS/Windows). On Linux, add to `docker-compose.yml` service definitions:

```yaml
extra_hosts:
  - "host.docker.internal:host-gateway"
```

(already present on the Python services).

## 2. Start

```bash
docker compose up -d --build          # core stack
docker compose --profile observability up -d   # + langfuse, prometheus, grafana
```

First boot order is handled by healthchecks: postgres → redis/rabbitmq/qdrant/minio → api →
workers → nginx. The API applies the schema idempotently on startup.

## 3. Seed demo data

```bash
docker compose exec api python -m scripts.seed
```

Creates: platform admin (`admin@nexus.dev`), the *Aurora Robotics* demo org
(`alice@nexus.dev` kb_manager, `bob@nexus.dev` member, both `demo-password-123`), an
organization KB with 3 sample documents (queued for ingestion), a private KB, a demo assistant,
tool registry, and the `aurora-demo-qa` evaluation dataset.

Ingestion completes asynchronously — it will finish once `EMBEDDING_BASE_URL` is reachable
(check `GET /readyz` and the documents page).

## 4. Verify

```bash
curl http://localhost/healthz
curl http://localhost/readyz      # per-dependency checks incl. llm
docker compose ps
docker compose logs -f api ingestion-worker agent-worker
```

Frontend: http://localhost · API docs: http://localhost/api/docs · RabbitMQ UI:
http://localhost:15672 · Grafana: http://localhost:3001 · Langfuse: http://localhost:3100

## 5. Run an end-to-end check

1. Log in as `alice@nexus.dev`.
2. Knowledge Bases → *Aurora Docs* → confirm 3 documents indexed.
3. Chat → ask *"How many vacation days do employees get?"* → expect a cited answer.
4. Open the execution inspector (⚙ on the message) → classification, retrieval stats, timings.
5. Ask something complex (*"Compare the handbook's equipment policy with what the Q3 report
   recommends"* as a two-part research question) with the crew enabled → watch `crew.*` events.

## Operations

```bash
docker compose logs -f <service>       # follow logs
docker compose restart api             # restart a service
docker compose pull && docker compose up -d --build   # upgrade
docker compose down                    # stop (volumes persist)
docker compose down -v                 # ⚠ destroy all data
```

### TLS in production

Terminate at nginx: mount certs and add a 443 server block (`listen 443 ssl; http2;`) with
`ssl_certificate` paths, redirect 80 → 443, and set `CORS_ORIGINS` to your real origin. The
included `nginx.conf` documents the shape; keep `/metrics` internal.

### Backups

- Postgres: `docker compose exec postgres pg_dump -U nexus nexus > backup.sql`
- MinIO: mirror the `nexus-documents` bucket (`mc mirror`)
- Qdrant: snapshot API or volume copy of `qdrant_data`

### Resource limits

The compose file ships without hard CPU/mem caps for local use. For server deployments add
per-service `deploy.resources.limits` (suggested: api 1 CPU/1 GB, workers 2 CPU/2 GB,
postgres 2 CPU/2 GB, qdrant 2 CPU/4 GB).

## Model server notes

- Any OpenAI-compatible endpoint works: vLLM, llama.cpp server, TGI+OpenAI shim, OpenAI itself.
- Embeddings must expose `POST /v1/embeddings` with `data[i].embedding` arrays.
- Reranker (optional) must expose `POST /rerank` in TEI/Jina/Cohere shape; leave
  `RERANKER_BASE_URL` empty to disable that stage.
- `LLM_TIMEOUT`, retry counts and token limits are env-tunable; no model names are hardcoded.
