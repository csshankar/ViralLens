from __future__ import annotations

import csv
import re
from typing import Any, Dict, List, Optional, Tuple

import docx
from docx.document import Document as DocxDocument
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table
from docx.text.paragraph import Paragraph
import openpyxl

from .table_utils import chunk_table_rows, normalize_table_rows, split_prose_paragraphs


def extract_docx(file_path: str) -> Dict[str, Any]:
    doc: DocxDocument = docx.Document(file_path)
    outline: List[Dict[str, Any]] = []
    heading_stack: List[Tuple[int, str]] = []
    prose_paragraphs: List[Dict[str, Any]] = []
    raw_chunks: List[Dict[str, Any]] = []
    table_count = 0
    last_caption: Optional[str] = None

    def section_path() -> Optional[str]:
        return " > ".join(h[1] for h in heading_stack) if heading_stack else None

    for child in doc.element.body.iterchildren():
        if isinstance(child, CT_P):
            para = Paragraph(child, doc)
            text = para.text.strip()
            if not text:
                continue
            style_name = (para.style.name or "") if para.style else ""
            m = re.match(r"Heading\s*(\d+)", style_name, re.IGNORECASE)
            if m:
                lvl = min(6, max(1, int(m.group(1))))
                while heading_stack and heading_stack[-1][0] >= lvl:
                    heading_stack.pop()
                heading_stack.append((lvl, text))
                outline.append({"title": text, "level": lvl, "page": None})
                last_caption = text
            else:
                prose_paragraphs.append(
                    {"text": text, "sectionPath": section_path(), "page": None}
                )
                if len(text) <= 110:
                    last_caption = text
        elif isinstance(child, CT_Tbl):
            if prose_paragraphs:
                raw_chunks.extend(split_prose_paragraphs(prose_paragraphs))
                prose_paragraphs = []
            tbl = Table(child, doc)
            rows = [[cell.text for cell in row.cells] for row in tbl.rows]
            norm_rows = normalize_table_rows(rows)
            if norm_rows:
                table_count += 1
                raw_chunks.extend(
                    chunk_table_rows(
                        norm_rows,
                        section_path=section_path(),
                        page_start=None,
                        page_end=None,
                        table_title=last_caption or f"Table {table_count}",
                    )
                )
            last_caption = None

    if prose_paragraphs:
        raw_chunks.extend(split_prose_paragraphs(prose_paragraphs))

    for idx, ch in enumerate(raw_chunks):
        ch["chunkIndex"] = idx

    return {
        "pageCount": max(1, len(raw_chunks) // 3),
        "tableCount": table_count,
        "isScannedPdf": False,
        "warning": None,
        "outline": outline[:80],
        "chunks": raw_chunks,
    }


def extract_xlsx(file_path: str) -> Dict[str, Any]:
    wb = openpyxl.load_workbook(file_path, data_only=True, read_only=True)
    raw_chunks: List[Dict[str, Any]] = []
    outline: List[Dict[str, Any]] = []
    table_count = 0

    for sheet_idx, sheet_name in enumerate(wb.sheetnames, start=1):
        ws = wb[sheet_name]
        rows = [list(r) for r in ws.iter_rows(values_only=True)]
        norm_rows = normalize_table_rows(rows)
        if not norm_rows:
            continue
        table_count += 1
        outline.append({"title": sheet_name, "level": 1, "page": sheet_idx})
        raw_chunks.extend(
            chunk_table_rows(
                norm_rows,
                section_path=sheet_name,
                page_start=sheet_idx,
                page_end=sheet_idx,
                table_title=sheet_name,
            )
        )

    wb.close()
    for idx, ch in enumerate(raw_chunks):
        ch["chunkIndex"] = idx

    return {
        "pageCount": max(1, len(wb.sheetnames)),
        "tableCount": table_count,
        "isScannedPdf": False,
        "warning": None,
        "outline": outline,
        "chunks": raw_chunks,
    }


def extract_csv(file_path: str) -> Dict[str, Any]:
    with open(file_path, "r", encoding="utf-8-sig", errors="replace", newline="") as f:
        reader = csv.reader(f)
        rows = [row for row in reader]

    norm_rows = normalize_table_rows(rows)
    chunks = (
        chunk_table_rows(
            norm_rows,
            section_path="CSV Data",
            page_start=1,
            page_end=1,
            table_title="CSV Table",
        )
        if norm_rows
        else []
    )
    for idx, ch in enumerate(chunks):
        ch["chunkIndex"] = idx

    return {
        "pageCount": 1,
        "tableCount": 1 if chunks else 0,
        "isScannedPdf": False,
        "warning": None,
        "outline": [{"title": "CSV Data", "level": 1, "page": 1}] if chunks else [],
        "chunks": chunks,
    }


def extract_text_or_markdown(file_path: str) -> Dict[str, Any]:
    with open(file_path, "r", encoding="utf-8", errors="replace") as f:
        raw = f.read()

    lines = raw.splitlines()
    outline: List[Dict[str, Any]] = []
    heading_stack: List[Tuple[int, str]] = []
    prose_paragraphs: List[Dict[str, Any]] = []
    raw_chunks: List[Dict[str, Any]] = []
    table_count = 0

    def section_path() -> Optional[str]:
        return " > ".join(h[1] for h in heading_stack) if heading_stack else None

    para_buf: List[str] = []
    i = 0

    def flush_para() -> None:
        nonlocal para_buf
        if para_buf:
            text = "\n".join(para_buf).strip()
            if text:
                prose_paragraphs.append(
                    {"text": text, "sectionPath": section_path(), "page": 1}
                )
            para_buf = []

    while i < len(lines):
        line = lines[i]
        heading_match = re.match(r"^(#{1,6})\s+(.+)$", line.strip())
        if heading_match:
            flush_para()
            lvl = len(heading_match.group(1))
            title = heading_match.group(2).strip()
            while heading_stack and heading_stack[-1][0] >= lvl:
                heading_stack.pop()
            heading_stack.append((lvl, title))
            outline.append({"title": title, "level": lvl, "page": 1})
            i += 1
            continue

        # Detect markdown pipe table
        if (
            "|" in line
            and i + 1 < len(lines)
            and re.match(r"^\s*\|?[\s:\-|]+\|[\s:\-|]*$", lines[i + 1])
        ):
            flush_para()
            if prose_paragraphs:
                raw_chunks.extend(split_prose_paragraphs(prose_paragraphs))
                prose_paragraphs = []

            table_lines = [line]
            j = i + 2
            while j < len(lines) and "|" in lines[j] and lines[j].strip():
                table_lines.append(lines[j])
                j += 1

            parsed_rows = []
            for tl in table_lines:
                cells = [c.strip() for c in tl.strip().strip("|").split("|")]
                parsed_rows.append(cells)

            norm_rows = normalize_table_rows(parsed_rows)
            if norm_rows:
                table_count += 1
                raw_chunks.extend(
                    chunk_table_rows(
                        norm_rows,
                        section_path=section_path(),
                        page_start=1,
                        page_end=1,
                        table_title=f"Table {table_count}",
                    )
                )
            i = j
            continue

        if not line.strip():
            flush_para()
        else:
            para_buf.append(line)
        i += 1

    flush_para()
    if prose_paragraphs:
        raw_chunks.extend(split_prose_paragraphs(prose_paragraphs))

    for idx, ch in enumerate(raw_chunks):
        ch["chunkIndex"] = idx

    return {
        "pageCount": 1,
        "tableCount": table_count,
        "isScannedPdf": False,
        "warning": None,
        "outline": outline[:80],
        "chunks": raw_chunks,
    }
