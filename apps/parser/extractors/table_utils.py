from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional


def estimate_tokens(text: str) -> int:
    # Conservative token approximation (~3.8 chars per token for tables/technical text)
    if not text:
        return 1
    return max(1, math.ceil(len(text) / 3.8))


def clean_cell(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"\s*\n\s*", " ", text).strip()
    text = text.replace("|", "\\|")
    return text


def normalize_table_rows(raw_rows: List[List[Any]]) -> List[List[str]]:
    if not raw_rows:
        return []
    cleaned: List[List[str]] = []
    max_cols = max((len(r) for r in raw_rows if r), default=0)
    if max_cols == 0:
        return []
    for row in raw_rows:
        cells = [clean_cell(c) for c in row]
        while len(cells) < max_cols:
            cells.append("")
        if any(c != "" for c in cells):
            cleaned.append(cells)

    # Drop completely empty columns
    non_empty_cols = [
        col_idx
        for col_idx in range(max_cols)
        if any(row[col_idx] != "" for row in cleaned)
    ]
    if not non_empty_cols:
        return []
    return [[row[c] for c in non_empty_cols] for row in cleaned]


def chunk_table_rows(
    rows: List[List[str]],
    *,
    section_path: Optional[str],
    page_start: Optional[int],
    page_end: Optional[int],
    table_title: Optional[str],
    max_tokens: int = 850,
) -> List[Dict[str, Any]]:
    """
    Converts a 2D table into one or more self-contained Markdown table chunks.
    Never splits mid-row, and repeats the header row in every sub-chunk.
    """
    if not rows:
        return []

    header = rows[0]
    body_rows = rows[1:] if len(rows) > 1 else []
    separator = ["---"] * len(header)

    def fmt_row(cells: List[str]) -> str:
        return "| " + " | ".join(cells) + " |"

    header_block = fmt_row(header) + "\n" + fmt_row(separator)
    prefix_parts = []
    if section_path:
        prefix_parts.append(f"Section: {section_path}")
    if table_title:
        prefix_parts.append(f"Table: {table_title}")
    if page_start is not None:
        page_label = (
            f"Page {page_start}"
            if page_end is None or page_end == page_start
            else f"Pages {page_start}-{page_end}"
        )
        prefix_parts.append(page_label)

    context_prefix = f"[{' | '.join(prefix_parts)}]\n" if prefix_parts else ""
    base_tokens = estimate_tokens(context_prefix + header_block)

    if not body_rows:
        content = context_prefix + header_block
        return [
            {
                "chunkType": "table",
                "sectionPath": section_path,
                "pageStart": page_start,
                "pageEnd": page_end,
                "tableTitle": table_title,
                "content": content,
                "tokenCount": estimate_tokens(content),
                "metadata": {
                    "rowCount": 1,
                    "columnCount": len(header),
                    "headers": header,
                },
            }
        ]

    chunks: List[Dict[str, Any]] = []
    current_rows: List[str] = []
    current_tokens = base_tokens

    for row in body_rows:
        row_line = fmt_row(row)
        row_tokens = estimate_tokens(row_line + "\n")
        if current_rows and current_tokens + row_tokens > max_tokens:
            content = context_prefix + header_block + "\n" + "\n".join(current_rows)
            chunks.append(
                {
                    "chunkType": "table",
                    "sectionPath": section_path,
                    "pageStart": page_start,
                    "pageEnd": page_end,
                    "tableTitle": table_title,
                    "content": content,
                    "tokenCount": estimate_tokens(content),
                    "metadata": {
                        "rowCount": len(current_rows),
                        "columnCount": len(header),
                        "headers": header,
                        "part": len(chunks) + 1,
                    },
                }
            )
            current_rows = [row_line]
            current_tokens = base_tokens + row_tokens
        else:
            current_rows.append(row_line)
            current_tokens += row_tokens

    if current_rows:
        content = context_prefix + header_block + "\n" + "\n".join(current_rows)
        chunks.append(
            {
                "chunkType": "table",
                "sectionPath": section_path,
                "pageStart": page_start,
                "pageEnd": page_end,
                "tableTitle": table_title,
                "content": content,
                "tokenCount": estimate_tokens(content),
                "metadata": {
                    "rowCount": len(current_rows),
                    "columnCount": len(header),
                    "headers": header,
                    "part": len(chunks) + 1,
                },
            }
        )

    return chunks


def split_prose_paragraphs(
    paragraphs: List[Dict[str, Any]],
    *,
    target_tokens: int = 520,
    overlap_paragraphs: int = 1,
) -> List[Dict[str, Any]]:
    """
    Splits a list of { text, sectionPath, page } prose paragraphs into bounded chunks
    preserving section boundaries and page spans.
    """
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
        page_start = min(pages) if pages else None
        page_end = max(pages) if pages else None
        body = "\n\n".join(p["text"] for p in items)
        prefix = f"[Section: {section_path}]\n" if section_path else ""
        content = prefix + body
        chunks.append(
            {
                "chunkType": "prose",
                "sectionPath": section_path,
                "pageStart": page_start,
                "pageEnd": page_end,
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

        # If section changes and buffer already has substantive text, start a fresh chunk
        if (
            buf
            and para.get("sectionPath") != buf[-1].get("sectionPath")
            and buf_tokens >= 140
        ):
            flush(buf)
            buf = [para]
            buf_tokens = t_count
            continue

        # Handle unusually huge single paragraph by splitting sentences
        if t_count > target_tokens * 1.4:
            if buf:
                flush(buf)
                buf = []
                buf_tokens = 0
            sentences = re.split(r"(?<=[.!?])\s+", text)
            sub: List[str] = []
            sub_toks = 0
            for sent in sentences:
                st = estimate_tokens(sent)
                if sub and sub_toks + st > target_tokens:
                    flush([{**para, "text": " ".join(sub)}])
                    sub = [sent]
                    sub_toks = st
                else:
                    sub.append(sent)
                    sub_toks += st
            if sub:
                flush([{**para, "text": " ".join(sub)}])
            continue

        if buf and buf_tokens + t_count > target_tokens:
            flush(buf)
            tail = buf[-overlap_paragraphs:] if overlap_paragraphs > 0 else []
            # Only carry overlap if same section
            tail = [t for t in tail if t.get("sectionPath") == para.get("sectionPath")]
            buf = [*tail, para]
            buf_tokens = sum(estimate_tokens(item["text"]) for item in buf)
        else:
            buf.append(para)
            buf_tokens += t_count

    flush(buf)
    return chunks
