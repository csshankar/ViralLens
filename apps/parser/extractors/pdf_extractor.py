from __future__ import annotations

import statistics
from typing import Any, Dict, List, Tuple

import pdfplumber
import pymupdf as fitz

from .table_utils import DocumentBuilder, normalize_table_rows


def _bbox_overlap_ratio(
    inner: Tuple[float, float, float, float],
    outer: Tuple[float, float, float, float],
) -> float:
    ix0, iy0, ix1, iy1 = inner
    ox0, oy0, ox1, oy1 = outer
    dx = max(0.0, min(ix1, ox1) - max(ix0, ox0))
    dy = max(0.0, min(iy1, oy1) - max(iy0, oy0))
    return (dx * dy) / max(1e-6, (ix1 - ix0) * (iy1 - iy0))


def _is_plausible_text_table(rows: List[List[str]]) -> bool:
    if len(rows) < 2:
        return False
    col_count = len(rows[0])
    if col_count < 2 or col_count > 16:
        return False
    total_cells = len(rows) * col_count
    avg_cell_len = sum(len(c) for r in rows for c in r) / max(1, total_cells)
    if avg_cell_len > 95:
        return False
    non_empty = sum(1 for r in rows for c in r if c)
    return (non_empty / max(1, total_cells)) >= 0.45


def extract_pdf(file_path: str) -> Dict[str, Any]:
    doc = fitz.open(file_path)
    page_count = len(doc)
    if page_count == 0:
        doc.close()
        return DocumentBuilder().build(1, warning="Empty PDF (0 pages).")

    # Single PyMuPDF pass: extract and cache page text dicts while measuring body font size & scanned status.
    page_dicts: List[Dict[str, Any]] = []
    font_sizes: List[float] = []
    total_chars = 0
    total_images = 0

    for idx in range(page_count):
        page = doc[idx]
        total_images += len(page.get_images(full=False))
        text_dict = page.get_text("dict")
        page_dicts.append(text_dict)
        for block in text_dict.get("blocks", []):
            if block.get("type") != 0:
                continue
            for line in block.get("lines", []):
                for span in line.get("spans", []):
                    txt = span.get("text", "").strip()
                    if txt:
                        total_chars += len(txt)
                        if idx < 15 and span.get("size"):
                            font_sizes.append(float(span["size"]))

    doc.close()
    body_font = statistics.median(font_sizes) if font_sizes else 10.5
    if total_chars < max(40, page_count * 25) and total_images > 0:
        return {
            "pageCount": page_count,
            "tableCount": 0,
            "isScannedPdf": True,
            "warning": "Scanned or image-only PDF detected (no extractable text layer). OCR is required before indexing.",
            "outline": [],
            "chunks": [],
        }

    builder = DocumentBuilder()
    with pdfplumber.open(file_path) as plumber_pdf:
        for page_idx, text_dict in enumerate(page_dicts):
            page_num = page_idx + 1
            plumber_page = plumber_pdf.pages[page_idx]

            found_tables = plumber_page.find_tables(
                table_settings={"vertical_strategy": "lines", "horizontal_strategy": "lines"}
            )
            if not found_tables:
                candidates = plumber_page.find_tables(
                    table_settings={
                        "vertical_strategy": "text",
                        "horizontal_strategy": "text",
                        "min_words_vertical": 3,
                        "min_words_horizontal": 2,
                    }
                )
                found_tables = [
                    tbl for tbl in candidates if _is_plausible_text_table(normalize_table_rows(tbl.extract() or []))
                ]

            elements: List[Dict[str, Any]] = []
            table_bboxes: List[Tuple[float, float, float, float]] = []
            for tbl in found_tables:
                norm_rows = normalize_table_rows(tbl.extract() or [])
                if len(norm_rows) < 2:
                    continue
                table_bboxes.append(tbl.bbox)
                elements.append({"kind": "table", "y0": float(tbl.bbox[1]), "x0": float(tbl.bbox[0]), "rows": norm_rows})

            for block in text_dict.get("blocks", []):
                if block.get("type") != 0:
                    continue
                bbox = tuple(block.get("bbox", (0, 0, 0, 0)))
                if table_bboxes and any(_bbox_overlap_ratio(bbox, tb) > 0.45 for tb in table_bboxes):
                    continue

                lines_text: List[str] = []
                span_sizes: List[float] = []
                bold_chars = 0
                total_block_chars = 0
                for line in block.get("lines", []):
                    line_buf = []
                    for span in line.get("spans", []):
                        s_txt = span.get("text", "")
                        if s_txt.strip():
                            line_buf.append(s_txt)
                            span_sizes.append(float(span.get("size", body_font)))
                            stripped_len = len(s_txt.strip())
                            total_block_chars += stripped_len
                            if (int(span.get("flags", 0)) & 16) or "bold" in str(span.get("font", "")).lower():
                                bold_chars += stripped_len
                    if line_buf:
                        lines_text.append("".join(line_buf).strip())

                block_text = " ".join(lines_text).strip()
                if not block_text:
                    continue

                avg_size = statistics.mean(span_sizes) if span_sizes else body_font
                is_bold = total_block_chars > 0 and (bold_chars / total_block_chars) > 0.75
                is_short = len(block_text) <= 120 and len(block_text.split()) <= 16
                is_heading = is_short and (
                    avg_size >= body_font * 1.18
                    or (is_bold and avg_size >= body_font * 0.98 and not block_text.endswith("."))
                )
                level = 1 if avg_size >= body_font * 1.45 else 2 if avg_size >= body_font * 1.2 else 3
                elements.append(
                    {
                        "kind": "heading" if is_heading else "prose",
                        "y0": float(bbox[1]),
                        "x0": float(bbox[0]),
                        "text": block_text,
                        "level": level,
                    }
                )

            elements.sort(key=lambda el: (round(el["y0"], 1), el.get("x0", 0.0)))
            builder.last_caption = None
            for el in elements:
                if el["kind"] == "heading":
                    builder.add_heading(el["level"], el["text"], page_num)
                elif el["kind"] == "prose":
                    builder.add_prose(el["text"], page_num)
                else:
                    builder.add_table(el["rows"], page_num, page_num)

    return builder.build(page_count)
