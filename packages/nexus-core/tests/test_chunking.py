"""Chunking strategy tests."""

from nexus_core.ingestion.chunking import chunk_pages
from nexus_core.ingestion.parsers import ParsedPage


def _page(content: str, page_number: int | None = 1) -> ParsedPage:
    return ParsedPage(page_number=page_number, content=content)


def test_recursive_split_respects_size():
    text = " ".join(["word"] * 500)  # ~2000 chars
    pages = [_page(text)]
    chunks = chunk_pages(pages, strategy="recursive", chunk_size=500, chunk_overlap=50)
    assert len(chunks) >= 3
    assert all(len(c.content) <= 700 for c in chunks)  # sentence-boundary tolerance
    assert [c.chunk_index for c in chunks] == list(range(len(chunks)))


def test_fixed_split_exact_windows():
    text = "abcdefghij" * 10  # 100 chars
    chunks = chunk_pages([_page(text)], strategy="fixed", chunk_size=30, chunk_overlap=0)
    assert all(len(c.content) <= 30 for c in chunks)
    assert len(chunks) == 4  # ceil(100/30)


def test_structure_split_keeps_headings():
    md = "# Intro\nIntro text here.\n\n# Details\nDetail text.\n" * 5
    chunks = chunk_pages([_page(md)], strategy="structure", chunk_size=200)
    headings = {c.heading for c in chunks}
    assert "Intro" in headings or "Details" in headings


def test_page_numbers_preserved():
    chunks = chunk_pages([_page("page one content", 1), _page("page two content", 2)],
                         strategy="fixed", chunk_size=100)
    assert {c.page_number for c in chunks} == {1, 2}
