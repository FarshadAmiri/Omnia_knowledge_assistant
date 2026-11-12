"""v2 feature tests: config validation, fusion math, expansion fallback, cosine."""

import pytest
from pydantic import ValidationError

from nexus_core.schemas.common import ConversationConfig
from nexus_core.services.semantic_cache import _cosine


def test_fusion_implies_expansion():
    cfg = ConversationConfig(retrieval={"rag_fusion": True})
    assert cfg.retrieval.query_expansion is True


def test_final_top_k_must_not_exceed_top_k():
    with pytest.raises(ValidationError):
        ConversationConfig(retrieval={"top_k": 5, "final_top_k": 10})


def test_human_in_the_loop_defaults():
    cfg = ConversationConfig()
    assert cfg.human_in_the_loop.enabled is False
    assert cfg.human_in_the_loop.max_clarifications == 2
    assert cfg.human_in_the_loop.allow_stop_asking is True


def test_document_ids_default_empty():
    assert ConversationConfig().retrieval.document_ids == []


def test_cosine_similarity():
    assert _cosine([1, 0], [1, 0]) == 1.0
    assert _cosine([1, 0], [0, 1]) == 0.0
    assert _cosine([1, 0], [-1, 0]) == -1.0
    assert _cosine([], [1]) == 0.0


def test_expansion_fallback_without_llm(monkeypatch):
    from nexus_core.retrieval import expansion

    async def boom(**kwargs):
        raise RuntimeError("no llm")

    monkeypatch.setattr(expansion, "chat_completion", boom)

    import asyncio

    result = asyncio.run(expansion.expand_query("what is the battery life?"))
    assert result == ["what is the battery life?"]


def test_table_block_split_repeats_header():
    from nexus_core.ingestion.chunking import _split_table_block

    rows = ["| Name | Value |", "| --- | --- |"] + [f"| item{i} | {i} |" for i in range(20)]
    table = "\n".join(rows)
    chunks = _split_table_block(table, chunk_size=120, overlap=0)
    assert len(chunks) > 1
    for chunk in chunks:
        assert chunk.startswith("| Name | Value |")
