from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Tuple


def estimate_tokens(text: str) -> int:
    return max(1, math.ceil(len(text) / 3.8)) if text else 1


def clean_cell(value: Any) -> str:
    if value is None:
        return ""
    text = re.sub(r"\s*\n\s*", " ", str(value).replace("\r\n", "\n").replace("\r", "\n")).strip()
    return text.replace("|", "\\|")


def normalize_table_rows(raw_rows: List[List[Any]]) -> List[List[str]]:
    max_cols = max((len(r) for r in raw_rows if r), default=0)
    if max_cols == 0:
        return []
    cleaned = [
        cells
        for row in raw_rows
        if any((cells := [clean_cell(c) for c in row] + [""] * (max_cols - len(row)))[:max_cols])
    ]
    cleaned = [r[:max_cols] for r in cleaned]
    non_empty_cols = [c for c in range(max_cols) if any(row[c] for row in cleaned)]
    return [[row[c] for c in non_empty_cols] for row in cleaned] if non_empty_cols else []


def _emit_table_chunk(
    content: str,
    row_count: int,
    header: List[str],
    section_path: Optional[str],
    page_start: Optional[int],
    page_end: Optional[int],
    table_title: Optional[str],
    part: Optional[int] = None,
) -> Dict[str, Any]:
    meta: Dict[str, Any] = {"rowCount": row_count, "columnCount": len(header), "headers": header}
    if part is not None:
        meta["part"] = part
    return {
        "chunkType": "table",
        "sectionPath": section_path,
        "pageStart": page_start,
        "pageEnd": page_end,
        "tableTitle": table_title,
        "content": content,
        "tokenCount": estimate_tokens(content),
        "metadata": meta,
    }


def chunk_table_rows(
    rows: List[List[str]],
    *,
    section_path: Optional[str],
    page_start: Optional[int],
    page_end: Optional[int],
    table_title: Optional[str],
    max_tokens: int = 850,
) -> List[Dict[str, Any]]:
    """Converts a 2D table into bounded Markdown table chunks repeating the header row."""
    if not rows:
        return []

    header, body_rows = rows[0], rows[1:]
    fmt_row = lambda cells: "| " + " | ".join(cells) + " |"
    header_block = fmt_row(header) + "\n" + fmt_row(["---"] * len(header))

    prefix_parts = [
        f"Section: {section_path}" if section_path else "",
        f"Table: {table_title}" if table_title else "",
        (
            f"Page {page_start}"
            if page_start is not None and (page_end is None or page_end == page_start)
            else f"Pages {page_start}-{page_end}"
            if page_start is not None
            else ""
        ),
    ]
    prefix_parts = [p for p in prefix_parts if p]
    context_prefix = f"[{' | '.join(prefix_parts)}]\n" if prefix_parts else ""
    base_tokens = estimate_tokens(context_prefix + header_block)

    if not body_rows:
        return [
            _emit_table_chunk(
                context_prefix + header_block, 1, header, section_path, page_start, page_end, table_title
            )
        ]

    chunks: List[Dict[str, Any]] = []
    current_rows: List[str] = []
    current_tokens = base_tokens

    for row in body_rows:
        row_line = fmt_row(row)
        row_tokens = estimate_tokens(row_line + "\n")
        if current_rows and current_tokens + row_tokens > max_tokens:
            chunks.append(
                _emit_table_chunk(
                    context_prefix + header_block + "\n" + "\n".join(current_rows),
                    len(current_rows),
                    header,
                    section_path,
                    page_start,
                    page_end,
                    table_title,
                    len(chunks) + 1,
                )
            )
            current_rows = [row_line]
            current_tokens = base_tokens + row_tokens
        else:
            current_rows.append(row_line)
            current_tokens += row_tokens

    if current_rows:
        chunks.append(
            _emit_table_chunk(
                context_prefix + header_block + "\n" + "\n".join(current_rows),
                len(current_rows),
                header,
                section_path,
                page_start,
                page_end,
                table_title,
                len(chunks) + 1,
            )
        )
    return chunks


def split_prose_paragraphs(
    paragraphs: List[Dict[str, Any]],
    *,
    target_tokens: int = 520,
    overlap_paragraphs: int = 1,
) -> List[Dict[str, Any]]:
    """Splits {text, sectionPath, page} paragraphs into bounded prose chunks."""
    if not paragraphs:
        return []

    chunks: List[Dict[str, Any]] = []
    buf: List[Dict[str, Any]] = []
    buf_tokens = 0

    def flush(items: List[Dict[str, Any]]) -> None:
        if not items:
            return
        section_path = items[-1].get("sectionPath")
        pages = [p["page"] for p in items if p.get("page") is not None]
        body = "\n\n".join(p["text"] for p in items)
        content = f"[Section: {section_path}]\n{body}" if section_path else body
        chunks.append(
            {
                "chunkType": "prose",
                "sectionPath": section_path,
                "pageStart": min(pages) if pages else None,
                "pageEnd": max(pages) if pages else None,
                "tableTitle": None,
                "content": content,
                "tokenCount": estimate_tokens(content),
                "metadata": {},
            }
        )

    for para in paragraphs:
        text = para["text"].strip()
        if not text:
            continue
        t_count = estimate_tokens(text)

        if buf and para.get("sectionPath") != buf[-1].get("sectionPath") and buf_tokens >= 140:
            flush(buf)
            buf, buf_tokens = [para], t_count
            continue

        if t_count > target_tokens * 1.4:
            if buf:
                flush(buf)
                buf, buf_tokens = [], 0
            sub: List[str] = []
            sub_toks = 0
            for sent in re.split(r"(?<=[.!?])\s+", text):
                st = estimate_tokens(sent)
                if sub and sub_toks + st > target_tokens:
                    flush([{**para, "text": " ".join(sub)}])
                    sub, sub_toks = [sent], st
                else:
                    sub.append(sent)
                    sub_toks += st
            if sub:
                flush([{**para, "text": " ".join(sub)}])
            continue

        if buf and buf_tokens + t_count > target_tokens:
            flush(buf)
            tail = [
                t
                for t in (buf[-overlap_paragraphs:] if overlap_paragraphs > 0 else [])
                if t.get("sectionPath") == para.get("sectionPath")
            ]
            buf = [*tail, para]
            buf_tokens = sum(estimate_tokens(item["text"]) for item in buf)
        else:
            buf.append(para)
            buf_tokens += t_count

    flush(buf)
    return chunks


class DocumentBuilder:
    """Shared heading-stack, prose-buffer, and table-emission helper across extractors."""

    def __init__(self) -> None:
        self.outline: List[Dict[str, Any]] = []
        self.heading_stack: List[Tuple[int, str]] = []
        self.prose: List[Dict[str, Any]] = []
        self.chunks: List[Dict[str, Any]] = []
        self.table_count = 0
        self.last_caption: Optional[str] = None

    @property
    def section_path(self) -> Optional[str]:
        return " > ".join(h[1] for h in self.heading_stack) if self.heading_stack else None

    def flush_prose(self) -> None:
        if self.prose:
            self.chunks.extend(split_prose_paragraphs(self.prose))
            self.prose = []

    def add_heading(self, level: int, title: str, page: Optional[int]) -> None:
        lvl = min(6, max(1, level))
        while self.heading_stack and self.heading_stack[-1][0] >= lvl:
            self.heading_stack.pop()
        self.heading_stack.append((lvl, title))
        self.outline.append({"title": title, "level": lvl, "page": page})
        self.last_caption = title

    def add_prose(self, text: str, page: Optional[int]) -> None:
        self.prose.append({"text": text, "sectionPath": self.section_path, "page": page})
        if len(text) <= 110:
            self.last_caption = text

    def add_table(
        self,
        rows: List[List[str]],
        page_start: Optional[int],
        page_end: Optional[int],
        default_title: Optional[str] = None,
    ) -> None:
        if not rows:
            return
        self.flush_prose()
        self.table_count += 1
        title = default_title or self.last_caption or f"Table {self.table_count}"
        self.chunks.extend(
            chunk_table_rows(
                rows,
                section_path=self.section_path,
                page_start=page_start,
                page_end=page_end,
                table_title=title,
            )
        )
        self.last_caption = None

    def build(self, page_count: int, warning: Optional[str] = None) -> Dict[str, Any]:
        self.flush_prose()
        for idx, ch in enumerate(self.chunks):
            ch["chunkIndex"] = idx
        return {
            "pageCount": max(1, page_count),
            "tableCount": self.table_count,
            "isScannedPdf": False,
            "warning": warning,
            "outline": self.outline[:80],
            "chunks": self.chunks,
        }
