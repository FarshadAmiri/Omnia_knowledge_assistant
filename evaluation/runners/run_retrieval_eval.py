"""Evaluation runner — deterministic retrieval metrics over a dataset.

Usage (inside the api container, after documents are indexed):
    docker compose exec api python /app/evaluation_runner.py \
        --dataset /app/evaluation/datasets/aurora_demo_qa.json \
        --kb-id <uuid> --mode hybrid --top-k 10 --out /app/evaluation/results/report.json

Metrics: Recall@K, Precision@K, MRR, nDCG — computed deterministically from
keyword/doc matching (no LLM judge). Optional LLM-judge generation metrics are
documented in docs/evaluation.md but kept out of the default path.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import uuid
from datetime import UTC, datetime
from pathlib import Path

sys.path.insert(0, "/app")

from nexus_core.config import get_settings  # noqa: E402
from nexus_core.db.session import get_sessionmaker, init_engine  # noqa: E402
from nexus_core.evaluation.metrics import mrr, ndcg, precision_at_k, recall_at_k  # noqa: E402
from nexus_core.logging import setup_logging  # noqa: E402
from nexus_core.retrieval.engine import RetrievalRequest, RetrievalService  # noqa: E402


async def run(dataset_path: str, kb_ids: list[str], mode: str, top_k: int, out: str | None) -> dict:
    dataset = json.loads(Path(dataset_path).read_text(encoding="utf-8"))
    settings = get_settings()
    init_engine(settings.database_url)
    sessionmaker = get_sessionmaker()

    per_question = []
    recalls, precisions, mrrs, ndcgs = [], [], [], []

    async with sessionmaker() as session:
        service = RetrievalService(session)
        for question in dataset["questions"]:
            result = await service.retrieve(RetrievalRequest(
                query=question["question"],
                knowledge_base_ids=[uuid.UUID(k) for k in kb_ids],
                mode=mode, top_k=top_k, final_top_k=top_k,
            ))
            expected_doc = question.get("expected_doc", "")
            keywords = [k.lower() for k in question.get("keywords", [])]
            relevance = [
                1.0 if c.document_filename == expected_doc
                else (0.5 if any(kw in c.content.lower() for kw in keywords) else 0.0)
                for c in result.chunks
            ]
            r, p, m, n = (recall_at_k(relevance, top_k), precision_at_k(relevance, top_k, 0.5),
                          mrr(relevance), ndcg(relevance, top_k))
            recalls.append(r); precisions.append(p); mrrs.append(m); ndcgs.append(n)
            per_question.append({
                "id": question["id"], "question": question["question"],
                "expected_doc": expected_doc, "hit": r > 0,
                "recall": round(r, 4), "precision": round(p, 4), "mrr": round(m, 4), "ndcg": round(n, 4),
                "top_files": [c.document_filename for c in result.chunks[:5]],
            })

    count = max(1, len(per_question))
    report = {
        "dataset": dataset.get("name"),
        "mode": mode,
        "top_k": top_k,
        "knowledge_base_ids": kb_ids,
        "timestamp": datetime.now(UTC).isoformat(),
        "metrics": {
            "recall_at_k": round(sum(recalls) / count, 4),
            "precision_at_k": round(sum(precisions) / count, 4),
            "mrr": round(sum(mrrs) / count, 4),
            "ndcg": round(sum(ndcgs) / count, 4),
        },
        "per_question": per_question,
    }
    print(json.dumps(report["metrics"], indent=2))
    if out:
        Path(out).parent.mkdir(parents=True, exist_ok=True)
        Path(out).write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"report written to {out}")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="NEXUS retrieval evaluation runner")
    parser.add_argument("--dataset", required=True)
    parser.add_argument("--kb-id", action="append", required=True)
    parser.add_argument("--mode", default="hybrid", choices=["dense", "sparse", "hybrid"])
    parser.add_argument("--top-k", type=int, default=10)
    parser.add_argument("--out", default=None)
    args = parser.parse_args()
    setup_logging("WARNING")
    asyncio.run(run(args.dataset, args.kb_id, args.mode, args.top_k, args.out))


if __name__ == "__main__":
    main()
