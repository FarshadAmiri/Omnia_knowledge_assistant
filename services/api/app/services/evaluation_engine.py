"""Admin RAG-pipeline evaluation engine.

Methodology (see the UI's "How this works" note and docs/evaluation.md):
1. **Auto question generation** — the LLM writes one grounded question per
   randomly selected document/chunk, tagged with difficulty
   (easy=factual lookup, medium=keyword/exact term, hard=multi-part reasoning)
   and the literal keywords a correct retrieval must surface.
2. **Deterministic retrieval metrics** — every question runs through the *real*
   configured pipeline (mode/top-k/alpha/rerank/expansion/fusion). Relevance is
   graded exactly: 1.0 for the ground-truth document, 0.5 for keyword matches.
   Recall@K, MRR, nDCG@K, Precision@K are computed deterministically.
3. **Latency** — per-question retrieval timing (mean/p50/p95) measured in the
   engine, not estimated.
4. **Optional inference quality** — if the main LLM is reachable, answers are
   generated with the same context construction as chat. If a judge LLM
   endpoint is configured (per-run or JUDGE_* env), faithfulness and relevance
   are scored 1-5 with rationales. These judge scores are LLM-opinionated —
   reported separately from the exact metrics, never mixed with them.

Runs are persisted (dataset + run rows) with the creating admin and timestamp
so reports form an auditable history.
"""

from __future__ import annotations

import json
import random
import time
import uuid
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus_core.clients import llm_client
from nexus_core.config import get_settings
from nexus_core.db import models
from nexus_core.evaluation.metrics import mrr, ndcg, precision_at_k, recall_at_k
from nexus_core.logging import get_logger
from nexus_core.retrieval.engine import RetrievalRequest, RetrievalService

log = get_logger(__name__)


class JudgeClient:
    """Optional separate LLM used to score answer quality (OpenAI-compatible)."""

    def __init__(self, base_url: str, api_key: str, model: str):
        from openai import AsyncOpenAI

        self.client = AsyncOpenAI(base_url=base_url, api_key=api_key or "sk-no-key-required", timeout=60)
        self.model = model

    async def score(self, question: str, answer: str, context: str) -> dict:
        prompt = (
            "You grade a RAG answer. Return strict JSON:\n"
            '{"faithfulness": <1-5>, "relevance": <1-5>, "rationale": "<one sentence>"}\n'
            "faithfulness = answer supported ONLY by the context (5 = every claim grounded, no invented facts);\n"
            "relevance = how completely the answer addresses the question (5 = fully).\n\n"
            f"Question: {question}\n\nContext:\n{context[:4000]}\n\nAnswer:\n{answer[:2000]}"
        )
        response = await self.client.chat.completions.create(
            model=self.model,
            messages=[{"role": "user", "content": prompt}],
            temperature=0.0,
            max_tokens=200,
        )
        return json.loads(response.choices[0].message.content or "{}")


async def _generate_question(session: AsyncSession, chunk: models.DocumentChunk,
                             document: models.Document, difficulty_hint: str) -> dict | None:
    settings = get_settings()
    prompt = (
        "Write ONE evaluation question for a RAG pipeline based ONLY on the passage below.\n"
        f"Difficulty: {difficulty_hint}. easy = direct factual lookup; medium = requires matching an exact "
        "term/number; hard = multi-part or needs combining two facts from the passage.\n"
        "Return strict JSON: {\"question\": \"...\", \"keywords\": [\"literal substring\", ...], "
        "\"difficulty\": \"easy|medium|hard\", \"type\": \"factual|keyword|multi_part\"}\n"
        "Keywords must be short literal strings that appear verbatim in a correct retrieval result "
        "(copy them from the passage). Never answer the question.\n\n"
        f"Passage (from document '{document.filename}'):\n{chunk.content[:2500]}"
    )
    try:
        result = await llm_client.chat_completion(
            messages=[{"role": "user", "content": prompt}],
            temperature=0.4, max_tokens=300, response_format_json=True)
        payload = json.loads(result.content)
        if not payload.get("question"):
            return None
        payload.setdefault("keywords", [])
        payload.setdefault("difficulty", difficulty_hint)
        payload.setdefault("type", "factual")
        payload["expected_doc"] = document.filename
        payload["source_chunk_id"] = str(chunk.id)
        return payload
    except Exception:
        log.exception("question generation failed for chunk", extra={"chunk": str(chunk.id)})
        return None


def _percentile(values: list[int], pct: float) -> int:
    if not values:
        return 0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, int(len(ordered) * pct))
    return ordered[idx]


async def execute_evaluation_run(run_id: uuid.UUID) -> None:
    """Background entrypoint: generates questions, evaluates, persists the report."""
    settings = get_settings()
    sessionmaker = __import__("nexus_core.db.session", fromlist=["get_sessionmaker"]).get_sessionmaker()

    try:
        async with sessionmaker() as session:
            run = await session.get(models.EvaluationRun, run_id)
            if run is None:
                return
            dataset = await session.get(models.EvaluationDataset, run.dataset_id)
            kb = await session.get(models.KnowledgeBase, uuid.UUID(run.knowledge_base_ids[0])) if run.knowledge_base_ids else None

            # ---- 1. sample source chunks -----------------------------------
            chunk_rows = (
                await session.execute(
                    select(models.DocumentChunk, models.Document)
                    .join(models.Document, models.Document.id == models.DocumentChunk.document_id)
                    .where(models.Document.knowledge_base_id == kb.id)
                    .order_by(models.DocumentChunk.created_at)
                )
            ).all()
            if not chunk_rows:
                run.status = "failed"
                run.results = {"error": "Collection has no indexed chunks — ingest documents first"}
                await session.commit()
                return
            random.shuffle(chunk_rows)
            target_n = min(len(dataset.questions or []) or 6, len(chunk_rows), 12)
            sampled = chunk_rows[:target_n]

            difficulty_cycle = ["easy", "medium", "hard"]
            questions: list[dict] = []
            for idx, (chunk, document) in enumerate(sampled):
                q = await _generate_question(session, chunk, document, difficulty_cycle[idx % 3])
                if q:
                    questions.append(q)
            if not questions:
                run.status = "failed"
                run.results = {"error": "Question generation failed (LLM unreachable?)"}
                await session.commit()
                return
            dataset.questions = questions
            await session.commit()

            # ---- 2. evaluate retrieval --------------------------------------
            service = RetrievalService(session)
            settings_cfg = run.results.get("settings") or {}
            retrieval_cfg = settings_cfg.get("retrieval", {})
            per_question = []
            recalls, mrrs, ndcgs, precs = [], [], [], []
            latencies: list[int] = []
            generation_scores: list[dict] = []

            llm_healthy = await llm_client.model_health()
            judge = None
            judge_cfg = settings_cfg.get("judge") or {}
            j_base = judge_cfg.get("base_url") or settings.judge_base_url
            j_model = judge_cfg.get("model") or settings.judge_model
            if j_base and j_model:
                judge = JudgeClient(j_base, judge_cfg.get("api_key") or settings.judge_api_key or "", j_model)

            for q in questions:
                started = time.perf_counter()
                result = await service.retrieve(RetrievalRequest(
                    query=q["question"],
                    knowledge_base_ids=[uuid.UUID(k) for k in run.knowledge_base_ids],
                    mode=retrieval_cfg.get("mode", run.mode),
                    top_k=run.top_k,
                    hybrid_alpha=retrieval_cfg.get("hybrid_alpha", 0.5),
                    reranking_enabled=retrieval_cfg.get("reranking_enabled", False),
                    final_top_k=run.top_k,
                    query_expansion=retrieval_cfg.get("query_expansion", False),
                ))
                latency_ms = int((time.perf_counter() - started) * 1000)
                latencies.append(latency_ms)

                relevance = [
                    1.0 if c.document_filename == q["expected_doc"]
                    else (0.5 if any(kw.lower() in c.content.lower() for kw in q.get("keywords", [])) else 0.0)
                    for c in result.chunks
                ]
                recalls.append(recall_at_k(relevance, run.top_k))
                mrrs.append(mrr(relevance))
                ndcgs.append(ndcg(relevance, run.top_k))
                precs.append(precision_at_k(relevance, run.top_k, 0.5))

                entry = {
                    "question": q["question"], "difficulty": q.get("difficulty"),
                    "type": q.get("type"), "expected_doc": q["expected_doc"],
                    "keywords": q.get("keywords", []),
                    "hit": bool(relevance and max(relevance, default=0) >= 1.0),
                    "recall": round(recalls[-1], 4), "mrr": round(mrrs[-1], 4),
                    "ndcg": round(ndcgs[-1], 4), "precision": round(precs[-1], 4),
                    "retrieval_ms": latency_ms,
                    "queries_used": result.queries_used, "fused": result.fused,
                    "top_sources": [{"filename": c.document_filename, "page": c.page_number,
                                     "score": round(c.score, 4)} for c in result.chunks[:5]],
                }

                # ---- optional generation + judge ---------------------------
                if llm_healthy and settings_cfg.get("include_generation", True):
                    gen_started = time.perf_counter()
                    context = "\n".join(f"[{i}] {c.document_filename}: {c.content[:800]}"
                                        for i, c in enumerate(result.chunks[:5], start=1)) or "(nothing)"
                    try:
                        gen = await llm_client.chat_completion(
                            messages=[
                                {"role": "system", "content": "Answer strictly from the numbered sources; cite as [n]. "
                                                              "If insufficient, say so."},
                                {"role": "user", "content": f"Question: {q['question']}\n\nSources:\n{context}"},
                            ],
                            temperature=0.1, max_tokens=600)
                        gen_ms = int((time.perf_counter() - gen_started) * 1000)
                        entry["answer_ms"] = gen_ms
                        entry["answer_excerpt"] = gen.content[:800]
                        if judge is not None:
                            try:
                                scores = await judge.score(q["question"], gen.content, context)
                                entry["judge"] = {
                                    "faithfulness": scores.get("faithfulness"),
                                    "relevance": scores.get("relevance"),
                                    "rationale": str(scores.get("rationale", ""))[:300],
                                    "model": j_model,
                                }
                                generation_scores.append(entry["judge"])
                            except Exception as judge_exc:
                                entry["judge_error"] = str(judge_exc)[:200]
                    except Exception as gen_exc:
                        entry["generation_error"] = str(gen_exc)[:200]

                per_question.append(entry)

            # ---- 3. aggregate report ----------------------------------------
            n = max(1, len(per_question))
            judge_faith = [j["faithfulness"] for j in generation_scores if isinstance(j.get("faithfulness"), (int, float))]
            judge_rel = [j["relevance"] for j in generation_scores if isinstance(j.get("relevance"), (int, float))]
            report = {
                "question_count": len(per_question),
                "retrieval": {
                    "recall_at_k": round(sum(recalls) / n, 4),
                    "precision_at_k": round(sum(precs) / n, 4),
                    "mrr": round(sum(mrrs) / n, 4),
                    "ndcg_at_k": round(sum(ndcgs) / n, 4),
                    "note": "deterministic: relevance graded against the ground-truth document and literal keywords",
                },
                "speed": {
                    "retrieval_ms_mean": round(sum(latencies) / n) if latencies else 0,
                    "retrieval_ms_p50": _percentile(latencies, 0.50),
                    "retrieval_ms_p95": _percentile(latencies, 0.95),
                },
                "inference_quality": (
                    {
                        "faithfulness_mean": round(sum(judge_faith) / len(judge_faith), 2) if judge_faith else None,
                        "relevance_mean": round(sum(judge_rel) / len(judge_rel), 2) if judge_rel else None,
                        "scored_answers": len(generation_scores),
                        "note": "LLM-judge scores (1-5) — opinionated, not deterministic",
                    }
                    if generation_scores
                    else {
                        "note": (
                            "not evaluated — configure a judge endpoint (JUDGE_BASE_URL/JUDGE_MODEL or per-run) "
                            "to score answer quality. Retrieval metrics remain fully deterministic."
                            if llm_healthy else "not evaluated — main LLM unreachable"
                        )
                    }
                ),
                "per_question": per_question,
            }
            run.results = report
            run.status = "completed"
            await session.commit()
            log.info("evaluation run completed", extra={"run_id": str(run_id), "questions": len(per_question)})

    except Exception as exc:
        log.exception("evaluation run failed", extra={"run_id": str(run_id)})
        try:
            async with sessionmaker() as session:
                run = await session.get(models.EvaluationRun, run_id)
                if run:
                    run.status = "failed"
                    run.results = {"error": str(exc)[:1000]}
                    await session.commit()
        except Exception:
            pass
