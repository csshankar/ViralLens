from __future__ import annotations

import csv
import re
from typing import Any, Dict, List

import docx
from docx.document import Document as DocxDocument
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table
from docx.text.paragraph import Paragraph
import openpyxl

from .table_utils import DocumentBuilder, normalize_table_rows


def extract_docx(file_path: str) -> Dict[str, Any]:
    doc: DocxDocument = docx.Document(file_path)
    builder = DocumentBuilder()

    for child in doc.element.body.iterchildren():
        if isinstance(child, CT_P):
            para = Paragraph(child, doc)
            text = para.text.strip()
            if not text:
                continue
            style_name = (para.style.name or "") if para.style else ""
            m = re.match(r"Heading\s*(\d+)", style_name, re.IGNORECASE)
            if m:
                builder.add_heading(int(m.group(1)), text, None)
            else:
                builder.add_prose(text, None)
        elif isinstance(child, CT_Tbl):
            tbl = Table(child, doc)
            norm_rows = normalize_table_rows([[cell.text for cell in row.cells] for row in tbl.rows])
            builder.add_table(norm_rows, None, None)

    result = builder.build(1)
    result["pageCount"] = max(1, len(result["chunks"]) // 3)
    return result


def extract_xlsx(file_path: str) -> Dict[str, Any]:
    wb = openpyxl.load_workbook(file_path, data_only=True, read_only=True)
    builder = DocumentBuilder()
    sheet_names = list(wb.sheetnames)

    for sheet_idx, sheet_name in enumerate(sheet_names, start=1):
        norm_rows = normalize_table_rows([list(r) for r in wb[sheet_name].iter_rows(values_only=True)])
        if not norm_rows:
            continue
        builder.add_heading(1, sheet_name, sheet_idx)
        builder.add_table(norm_rows, sheet_idx, sheet_idx, default_title=sheet_name)

    wb.close()
    return builder.build(len(sheet_names))


def extract_csv(file_path: str) -> Dict[str, Any]:
    with open(file_path, "r", encoding="utf-8-sig", errors="replace", newline="") as f:
        norm_rows = normalize_table_rows(list(csv.reader(f)))

    builder = DocumentBuilder()
    if norm_rows:
        builder.add_heading(1, "CSV Data", 1)
        builder.add_table(norm_rows, 1, 1, default_title="CSV Table")
    return builder.build(1)


def extract_text_or_markdown(file_path: str) -> Dict[str, Any]:
    with open(file_path, "r", encoding="utf-8", errors="replace") as f:
        lines = f.read().splitlines()

    builder = DocumentBuilder()
    para_buf: List[str] = []

    def flush_para() -> None:
        if para_buf:
            text = "\n".join(para_buf).strip()
            if text:
                builder.add_prose(text, 1)
            para_buf.clear()

    i = 0
    while i < len(lines):
        line = lines[i]
        heading_match = re.match(r"^(#{1,6})\s+(.+)$", line.strip())
        if heading_match:
            flush_para()
            builder.add_heading(len(heading_match.group(1)), heading_match.group(2).strip(), 1)
            i += 1
            continue

        if "|" in line and i + 1 < len(lines) and re.match(r"^\s*\|?[\s:\-|]+\|[\s:\-|]*$", lines[i + 1]):
            flush_para()
            table_lines = [line]
            j = i + 2
            while j < len(lines) and "|" in lines[j] and lines[j].strip():
                table_lines.append(lines[j])
                j += 1
            norm_rows = normalize_table_rows(
                [[c.strip() for c in tl.strip().strip("|").split("|")] for tl in table_lines]
            )
            builder.add_table(norm_rows, 1, 1, default_title=f"Table {builder.table_count + 1}")
            i = j
            continue

        if not line.strip():
            flush_para()
        else:
            para_buf.append(line)
        i += 1

    flush_para()
    return builder.build(1)
