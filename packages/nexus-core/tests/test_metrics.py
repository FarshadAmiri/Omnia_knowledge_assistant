"""Deterministic metric unit tests."""

from nexus_core.evaluation.metrics import mrr, ndcg, precision_at_k, recall_at_k


def test_recall_at_k_hit():
    relevance = [0.0, 1.0, 0.5, 0.0]
    assert recall_at_k(relevance, 4) == 1.0  # the single fully-relevant doc is in top-4


def test_recall_at_k_miss():
    relevance = [0.0, 0.0, 0.5, 0.0]
    assert recall_at_k(relevance, 4) == 0.0


def test_precision_at_k():
    relevance = [1.0, 0.5, 0.0, 0.0]
    assert precision_at_k(relevance, 4) == 0.5
    assert precision_at_k(relevance, 1) == 1.0


def test_mrr():
    assert mrr([0.0, 1.0]) == 0.5
    assert mrr([1.0, 0.0]) == 1.0
    assert mrr([0.0, 0.0]) == 0.0


def test_ndcg_perfect_and_partial():
    assert ndcg([1.0, 0.0], 2) == 1.0
    value = ndcg([0.0, 1.0], 2)
    assert 0.0 < value < 1.0
