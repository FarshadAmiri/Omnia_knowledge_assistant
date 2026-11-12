"""Chunking strategies: fixed-size with overlap, recursive splitting, structure-aware.

All strategies preserve page numbers, heading hierarchy and chunk order so that
citations can point back to the exact source location.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from nexus_core.ingestion.parsers import ParsedPage


@dataclass
class Chunk:
    chunk_index: int
    content: str
    page_number: int | None
    heading: str | None
    metadata: dict


_HEADING_RE = re.compile(r"^(#{1,6})\s+(.*)$")
_SENTENCE_RE = re.compile(r"(?<=[.!?])\s+")


def _count_tokens(text: str) -> int:
    # Approximation: ~4 chars per token; good enough for budgeting
    return max(1, len(text) // 4)


def _split_paragraphs(text: str) -> list[str]:
    return [p for p in re.split(r"\n\s*\n", text) if p.strip()]


def _split_table_block(table: str, chunk_size: int, overlap: int) -> list[str]:
    """Split a markdown table by rows, repeating the header in every chunk."""
    lines = [l for l in table.strip().splitlines() if l.strip()]
    if len(lines) <= 2:
        return [table]
    header, separator, body = lines[0], lines[1], lines[2:]
    chunks: list[str] = []
    current: list[str] = [header, separator]
    current_len = len(header) + len(separator)

    def flush() -> None:
        nonlocal current, current_len
        if len(current) > 2:
            chunks.append("\n".join(current))
        current = [header, separator]
        current_len = len(header) + len(separator)

    for row in body:
        if current_len + len(row) > chunk_size and len(current) > 2:
            flush()
        current.append(row)
        current_len += len(row)
    flush()
    return chunks


def _fixed_split(text: str, chunk_size: int, overlap: int) -> list[str]:
    step = max(1, chunk_size - overlap)
    return [text[i : i + chunk_size] for i in range(0, len(text), step)] if text else []


def _recursive_split(text: str, chunk_size: int, overlap: int) -> list[str]:
    """Paragraph → sentence → character fallback split with overlap."""
    if len(text) <= chunk_size:
        return [text] if text.strip() else []

    paragraphs = _split_paragraphs(text)
    chunks: list[str] = []
    current: list[str] = []
    current_len = 0

    def flush() -> None:
        nonlocal current, current_len
        if current:
            chunks.append("\n\n".join(current))
            tail = chunks[-1][-overlap:] if overlap and len(chunks[-1]) > overlap else ""
            current = [tail] if tail else []
            current_len = len(tail)

    for para in paragraphs:
        # Markdown tables stay structured: split by rows with header repetition
        if para.lstrip().startswith("|") and "\n" in para:
            if len(para) <= chunk_size:
                if current_len + len(para) > chunk_size:
                    flush()
                current.append(para)
                current_len += len(para)
            else:
                flush()
                pieces = _split_table_block(para, chunk_size, overlap)
                for piece in pieces:
                    if current_len + len(piece) > chunk_size:
                        flush()
                    current.append(piece)
                    current_len += len(piece)
            continue
        if len(para) > chunk_size:
            for sentence in _SENTENCE_RE.split(para):
                if len(sentence) > chunk_size:
                    for piece in _fixed_split(sentence, chunk_size, overlap):
                        flush()
                        chunks.append(piece)
                    continue
                if current_len + len(sentence) > chunk_size:
                    flush()
                current.append(sentence)
                current_len += len(sentence)
            continue
        if current_len + len(para) > chunk_size:
            flush()
        current.append(para)
        current_len += len(para)
    if current:
        chunks.append("\n\n".join(current))
    return [c for c in chunks if c.strip()]


def _structure_split(pages: list[ParsedPage], chunk_size: int) -> list[tuple[str, int | None, str | None]]:
    """Split on markdown/heading boundaries, keeping the active heading context."""
    sections: list[tuple[str, int | None, str | None]] = []  # (text, page, heading)
    current_heading: str | None = None
    buffer: list[str] = []

    def flush(page: int | None) -> None:
        if buffer:
            text = "\n\n".join(buffer).strip()
            if text:
                sections.append((text, page, current_heading))
            buffer.clear()

    for page in pages:
        if page.content.startswith("## ") and page.headings and len(pages) == 1:
            # DOCX pre-marked headings inline
            pass
        for line in page.content.splitlines():
            match = _HEADING_RE.match(line.strip())
            if match:
                flush(page.page_number)
                current_heading = match.group(2).strip()
                buffer.append(line.strip())
            else:
                buffer.append(line)
                if sum(len(l) for l in buffer) > chunk_size * 2:
                    flush(page.page_number)
        flush(page.page_number)
    return sections


def chunk_pages(
    pages: list[ParsedPage],
    strategy: str = "recursive",
    chunk_size: int = 1000,
    chunk_overlap: int = 150,
) -> list[Chunk]:
    """Produce ordered chunks from parsed pages."""
    chunks: list[Chunk] = []
    idx = 0

    if strategy == "structure":
        for text, page_number, heading in _structure_split(pages, chunk_size):
            pieces = _recursive_split(text, chunk_size, chunk_overlap)
            for piece in pieces:
                chunks.append(
                    Chunk(chunk_index=idx, content=piece, page_number=page_number, heading=heading, metadata={})
                )
                idx += 1
        return chunks

    if strategy == "fixed":
        for page in pages:
            for piece in _fixed_split(page.content, chunk_size, chunk_overlap):
                if piece.strip():
                    chunks.append(
                        Chunk(
                            chunk_index=idx,
                            content=piece.strip(),
                            page_number=page.page_number,
                            heading=None,
                            metadata={},
                        )
                    )
                    idx += 1
        return chunks

    # recursive (default): chunk within pages to keep page attribution accurate
    for page in pages:
        pieces = _recursive_split(page.content, chunk_size, chunk_overlap)
        for piece in pieces:
            first_heading = page.headings[0] if page.headings else None
            chunks.append(
                Chunk(
                    chunk_index=idx,
                    content=piece.strip(),
                    page_number=page.page_number,
                    heading=first_heading,
                    metadata={"headings": page.headings[:10]},
                )
            )
            idx += 1
    return chunks
