"""Document parsers: PDF, DOCX, TXT, Markdown, CSV, XLSX, HTML.

Production notes
================
* **PDF text re-flow**: raw PDF extraction frequently emits one word/fragment
  per line. ``_reflow_text`` reconstructs paragraphs (de-hyphenation, line
  joining) while preserving headings, list items and table rows.
* **Tables**: PDF tables are detected with pdfplumber and emitted as markdown
  tables inline per page. DOCX/XLSX/CSV tables are converted to markdown
  tables (header row + rows) so the LLM receives structured, parseable data.
  Charts/images are NOT interpreted (documented future work — needs vision).
* Heavy AI-grade parsing (Docling with layout models/OCR) remains optional
  behind ``PARSING_BACKEND=docling``.

Output is a list of pages: [{page_number, content, headings, metadata}].
"""

from __future__ import annotations

import csv
import io
import os
import re
from dataclasses import dataclass, field
from typing import Any

from nexus_core.logging import get_logger

log = get_logger(__name__)


class ParseError(Exception):
    pass


@dataclass
class ParsedPage:
    page_number: int | None
    content: str
    headings: list[str] = field(default_factory=list)
    metadata: dict[str, Any] = field(default_factory=dict)


def _clean(text: str) -> str:
    return "\n".join(line.rstrip() for line in text.splitlines() if line.strip())


# ------------------------------------------------------------------ text re-flow
_BULLET_RE = re.compile(r"^\s*([•▪◦‣·\-*]|\d+[.)]|[a-z][.)])\s+", re.IGNORECASE)
_TABLE_ROW_RE = re.compile(r"^\s*\|")
_HEADING_RE = re.compile(r"^#{1,6}\s+")
# Word-ish fragment: latin/digits/punctuation, currency, and Persian/Arabic ranges
_WORD_RE = re.compile(r"^[A-Za-z0-9\u00C0-\u024F\u0600-\u06FF$€%&#@()+'\"\-—–/:.,;?!]+$")


def _is_fragment(line: str) -> bool:
    """True when a line looks like a broken-off fragment of a paragraph."""
    stripped = line.strip()
    if not stripped:
        return False
    if _HEADING_RE.match(stripped) or _BULLET_RE.match(stripped) or _TABLE_ROW_RE.match(stripped):
        return False
    # Short lines of standalone words (PDF extraction artifact)
    words = stripped.split()
    if len(words) <= 6 and all(_WORD_RE.match(w.strip(",.;:!?()")) for w in words):
        return True
    return False


def _reflow_text(text: str) -> str:
    """Reconstruct paragraphs from PDF-style fragmented text."""
    lines = text.splitlines()
    out: list[str] = []
    buffer: list[str] = []

    def flush() -> None:
        if buffer:
            joined = " ".join(w.strip() for w in buffer if w.strip())
            # De-hyphenate: "continu-\nation" -> "continuation"
            joined = re.sub(r"(\w)-\s+(\w)", r"\1\2", joined)
            joined = re.sub(r"\s{2,}", " ", joined)
            out.append(joined)
            buffer.clear()

    for line in lines:
        if not line.strip():
            flush()
            out.append("")
            continue
        if _is_fragment(line):
            buffer.append(line)
            continue
        flush()
        out.append(line)
    flush()

    # Collapse runs of blank lines
    result: list[str] = []
    for line in out:
        if line == "" and result and result[-1] == "":
            continue
        result.append(line)
    return "\n".join(result).strip()


def _markdown_table(header: list[str], rows: list[list[str]]) -> str:
    """Render a table as markdown (LLM-parseable), with escaped pipes."""
    def esc(cells: list[str]) -> list[str]:
        return [str(c).replace("|", "\\|").replace("\n", " ").strip() or " " for c in cells]

    header = esc(header)
    body = [esc(r) for r in rows]
    width = len(header)
    normalized = [ (r + [" "] * width)[:width] for r in body ]
    md = ["| " + " | ".join(header) + " |", "| " + " | ".join(["---"] * width) + " |"]
    md += ["| " + " | ".join(r) + " |" for r in normalized]
    return "\n".join(md)


def _rows_to_markdown(rows: list[list[str]], max_rows: int = 200) -> str | None:
    if not rows:
        return None
    rows = rows[:max_rows]
    # Drop fully-empty rows
    rows = [r for r in rows if any(str(c).strip() for c in r)]
    if len(rows) < 2:
        return None
    return _markdown_table(rows[0], rows[1:])


# ------------------------------------------------------------------ per-format
def parse_pdf(data: bytes, filename: str) -> list[ParsedPage]:
    if os.environ.get("PARSING_BACKEND") == "docling":
        return _parse_with_docling(data, filename)
    try:
        from pypdf import PdfReader
    except ImportError as exc:
        raise ParseError("pypdf not installed (install nexus-core[parsing])") from exc

    try:
        reader = PdfReader(io.BytesIO(data))
        pages: list[ParsedPage] = []
        table_errors = 0
        for i, page in enumerate(reader.pages, start=1):
            text = page.extract_text() or ""
            parts: list[str] = []
            if text.strip():
                parts.append(_reflow_text(text))

            # Structured table extraction (pdfplumber, best-effort)
            try:
                import pdfplumber

                with pdfplumber.open(io.BytesIO(data), pages=[i]) as pdf:
                    plumb_page = pdf.pages[0]
                    for t_idx, table in enumerate(plumb_page.extract_tables() or [], start=1):
                        md = _rows_to_markdown(table)
                        if md:
                            parts.append(f"### Table {t_idx} (page {i})\n\n{md}")
            except ImportError:
                pass  # pdfplumber optional; text-only fallback
            except Exception:
                table_errors += 1

            content = "\n\n".join(parts).strip()
            if content:
                pages.append(ParsedPage(page_number=i, content=content))
        if not pages:
            raise ParseError("No extractable text (scanned PDF? enable OCR or docling backend)")
        if table_errors:
            log.warning("pdf table extraction errors", extra={"pages": table_errors})
        return pages
    except ParseError:
        raise
    except Exception as exc:
        raise ParseError(f"PDF parsing failed: {exc}") from exc


def parse_docx(data: bytes, filename: str) -> list[ParsedPage]:
    try:
        import docx  # python-docx
    except ImportError as exc:
        raise ParseError("python-docx not installed") from exc
    try:
        document = docx.Document(io.BytesIO(data))
        parts: list[str] = []
        headings: list[str] = []
        for para in document.paragraphs:
            text = para.text.strip()
            if not text:
                continue
            if para.style and para.style.name and para.style.name.lower().startswith("heading"):
                headings.append(text)
                parts.append(f"## {text}")
            else:
                parts.append(text)

        # Tables as markdown (first row = header)
        for t_idx, table in enumerate(document.tables, start=1):
            rows = [[cell.text.strip() for cell in row.cells] for row in table.rows]
            md = _rows_to_markdown(rows)
            if md:
                parts.append(f"### Table {t_idx}\n\n{md}")

        content = _clean("\n\n".join(parts))
        if not content:
            raise ParseError("Empty DOCX")
        return [ParsedPage(page_number=None, content=content, headings=headings)]
    except ParseError:
        raise
    except Exception as exc:
        raise ParseError(f"DOCX parsing failed: {exc}") from exc


def parse_text(data: bytes) -> list[ParsedPage]:
    text = data.decode("utf-8", errors="replace")
    if not text.strip():
        raise ParseError("Empty text file")
    return [ParsedPage(page_number=None, content=_clean(text))]


def parse_markdown(data: bytes) -> list[ParsedPage]:
    text = data.decode("utf-8", errors="replace")
    if not text.strip():
        raise ParseError("Empty markdown file")
    headings = [line.lstrip("#").strip() for line in text.splitlines() if line.strip().startswith("#")]
    return [ParsedPage(page_number=None, content=_clean(text), headings=headings[:50])]


def parse_csv(data: bytes) -> list[ParsedPage]:
    text = data.decode("utf-8-sig", errors="replace")
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        raise ParseError("Empty CSV")
    md = _rows_to_markdown(rows)
    header = rows[0]
    content = f"### Spreadsheet data ({len(rows) - 1} rows)\n\n{md}" if md else "Columns: " + ", ".join(header)
    return [ParsedPage(page_number=None, content=content, metadata={"rows": len(rows) - 1, "columns": header})]


def parse_xlsx(data: bytes) -> list[ParsedPage]:
    try:
        import openpyxl
    except ImportError as exc:
        raise ParseError("openpyxl not installed") from exc
    try:
        workbook = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        pages: list[ParsedPage] = []
        for sheet in workbook.worksheets:
            rows = [[("" if v is None else str(v)) for v in row] for row in sheet.iter_rows(values_only=True)]
            rows = [r for r in rows if any(c.strip() for c in r)]
            md = _rows_to_markdown(rows)
            if not md:
                continue
            pages.append(ParsedPage(
                page_number=None,
                content=f"### Sheet: {sheet.title} ({len(rows) - 1} rows)\n\n{md}",
                metadata={"sheet": sheet.title},
            ))
        if not pages:
            raise ParseError("Empty workbook")
        return pages
    except ParseError:
        raise
    except Exception as exc:
        raise ParseError(f"XLSX parsing failed: {exc}") from exc


def parse_html(data: bytes) -> list[ParsedPage]:
    text = data.decode("utf-8", errors="replace")
    try:
        from bs4 import BeautifulSoup

        soup = BeautifulSoup(text, "lxml")
        for tag in soup(["script", "style", "noscript"]):
            tag.decompose()
        headings = [h.get_text(strip=True) for h in soup.find_all(["h1", "h2", "h3"])][:50]
        # HTML tables → markdown
        parts: list[str] = []
        for t_idx, table in enumerate(soup.find_all("table"), start=1):
            rows = []
            for tr in table.find_all("tr"):
                cells = [c.get_text(strip=True) for c in tr.find_all(["th", "td"])]
                if cells:
                    rows.append(cells)
            md = _rows_to_markdown(rows)
            if md:
                parts.append(md)
            table.decompose()
        body_text = _clean(soup.get_text(separator="\n"))
        if parts:
            body_text = body_text + "\n\n" + "\n\n".join(parts)
        content = body_text
    except Exception:
        import re

        content = _clean(re.sub(r"<[^>]+>", "\n", text))
        headings = []
    if not content.strip():
        raise ParseError("No text content in HTML")
    return [ParsedPage(page_number=None, content=content, headings=headings)]


def _parse_with_docling(data: bytes, filename: str) -> list[ParsedPage]:
    """Optional high-quality backend (layout models + table structure + OCR). Lazy import."""
    try:
        from docling.document_converter import DocumentConverter
    except ImportError as exc:
        raise ParseError("docling not installed (nexus-core[docling]) — falling back is caller's choice") from exc
    import tempfile
    from pathlib import Path

    suffix = Path(filename).suffix or ".bin"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(data)
        tmp_path = tmp.name
    try:
        result = DocumentConverter().convert(tmp_path)
        document = result.document
        markdown = document.export_to_markdown()
        if not markdown.strip():
            raise ParseError("Docling produced no content")
        return [ParsedPage(page_number=None, content=_clean(markdown))]
    except ParseError:
        raise
    except Exception as exc:
        raise ParseError(f"Docling parsing failed: {exc}") from exc
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass


_PARSERS: dict[str, Any] = {
    "pdf": parse_pdf,
    "docx": parse_docx,
    "txt": parse_text,
    "md": parse_markdown,
    "csv": parse_csv,
    "xlsx": parse_xlsx,
    "html": parse_html,
    "htm": parse_html,
}


def parse_document(filename: str, data: bytes, mime_type: str = "") -> list[ParsedPage]:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    parser = _PARSERS.get(ext)
    if parser is None:
        if mime_type.startswith("text/") or ext in ("log", "json", "yaml", "yml", "xml"):
            return parse_text(data)
        raise ParseError(f"Unsupported file extension: .{ext}")
    return parser(data, filename) if parser in (parse_pdf, parse_docx) else parser(data)
