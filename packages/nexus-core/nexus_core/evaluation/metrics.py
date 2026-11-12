"""Deterministic retrieval metrics (no LLM judge required)."""

from __future__ import annotations

import math


def recall_at_k(relevance: list[float], k: int, min_relevance: float = 1.0) -> float:
    top = relevance[:k]
    relevant_total = sum(1 for r in relevance if r >= min_relevance)
    if relevant_total == 0:
        return 0.0
    hits = sum(1 for r in top if r >= min_relevance)
    return hits / relevant_total


def precision_at_k(relevance: list[float], k: int, min_relevance: float = 0.5) -> float:
    top = relevance[:k]
    if not top:
        return 0.0
    return sum(1 for r in top if r >= min_relevance) / len(top)


def mrr(relevance: list[float], min_relevance: float = 1.0) -> float:
    for rank, r in enumerate(relevance, start=1):
        if r >= min_relevance:
            return 1.0 / rank
    return 0.0


def ndcg(relevance: list[float], k: int) -> float:
    def dcg(scores: list[float]) -> float:
        return sum(s / math.log2(i + 2) for i, s in enumerate(scores[:k]))

    actual = dcg(relevance)
    ideal = dcg(sorted(relevance, reverse=True))
    return actual / ideal if ideal > 0 else 0.0
