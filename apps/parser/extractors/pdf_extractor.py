from __future__ import annotations

import statistics
from typing import Any, Dict, List, Optional, Tuple

import pymupdf as fitz
import pdfplumber

from .table_utils import chunk_table_rows, normalize_table_rows, split_prose_paragraphs


class ScannedPdfError(Exception):
    pass


def _bbox_overlap_ratio(
    inner: Tuple[float, float, float, float],
    outer: Tuple[float, float, float, float],
) -> float:
    ix0, iy0, ix1, iy1 = inner
    ox0, oy0, ox1, oy1 = outer
    dx = max(0.0, min(ix1, ox1) - max(ix0, ox0))
    dy = max(0.0, min(iy1, oy1) - max(iy0, oy0))
    inter_area = dx * dy
    inner_area = max(1e-6, (ix1 - ix0) * (iy1 - iy0))
    return inter_area / inner_area


def _is_plausible_text_table(rows: List[List[str]]) -> bool:
    if len(rows) < 2:
        return False
    col_count = len(rows[0])
    if col_count < 2 or col_count > 16:
        return False
    avg_cell_len = sum(len(c) for r in rows for c in r) / max(1, len(rows) * col_count)
    # Reject false-positive tables made of multi-sentence prose columns
    if avg_cell_len > 95:
        return False
    non_empty = sum(1 for r in rows for c in r if c != "")
    density = non_empty / max(1, len(rows) * col_count)
    return density >= 0.45


def extract_pdf(file_path: str) -> Dict[str, Any]:
    doc = fitz.open(file_path)
    page_count = len(doc)
    if page_count == 0:
        doc.close()
        return {
            "pageCount": 1,
            "tableCount": 0,
            "isScannedPdf": False,
            "warning": "Empty PDF (0 pages).",
            "outline": [],
            "chunks": [],
        }

    # Estimate median body font size across first up to 15 pages
    font_sizes: List[float] = []
    total_chars = 0
    total_images = 0

    for idx in range(page_count):
        page = doc[idx]
        total_images += len(page.get_images(full=False))
        text_dict = page.get_text("dict")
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

    body_font = statistics.median(font_sizes) if font_sizes else 10.5
    is_scanned = total_chars < max(40, page_count * 25) and total_images > 0

    if is_scanned:
        doc.close()
        return {
            "pageCount": page_count,
            "tableCount": 0,
            "isScannedPdf": True,
            "warning": "Scanned or image-only PDF detected (no extractable text layer). OCR is required before indexing.",
            "outline": [],
            "chunks": [],
        }

    outline: List[Dict[str, Any]] = []
    heading_stack: List[Tuple[int, str]] = []
    prose_paragraphs: List[Dict[str, Any]] = []
    raw_chunks: List[Dict[str, Any]] = []
    table_count = 0

    def current_section_path() -> Optional[str]:
        if not heading_stack:
            return None
        return " > ".join(h[1] for h in heading_stack)

    with pdfplumber.open(file_path) as plumber_pdf:
        for page_idx in range(page_count):
            page_num = page_idx + 1
            fitz_page = doc[page_idx]
            plumber_page = plumber_pdf.pages[page_idx]

            # 1. Detect line-based tables first (most reliable)
            found_tables = plumber_page.find_tables(
                table_settings={
                    "vertical_strategy": "lines",
                    "horizontal_strategy": "lines",
                }
            )

            # Fallback to whitespace/text alignment only if no ruled tables found
            if not found_tables:
                candidates = plumber_page.find_tables(
                    table_settings={
                        "vertical_strategy": "text",
                        "horizontal_strategy": "text",
                        "min_words_vertical": 3,
                        "min_words_horizontal": 2,
                    }
                )
                filtered = []
                for tbl in candidates:
                    norm = normalize_table_rows(tbl.extract() or [])
                    if _is_plausible_text_table(norm):
                        filtered.append(tbl)
                found_tables = filtered

            table_items: List[Dict[str, Any]] = []
            table_bboxes: List[Tuple[float, float, float, float]] = []
            for tbl in found_tables:
                norm_rows = normalize_table_rows(tbl.extract() or [])
                if not norm_rows or len(norm_rows) < 2:
                    continue
                table_bboxes.append(tbl.bbox)
                table_items.append(
                    {
                        "kind": "table",
                        "y0": float(tbl.bbox[1]),
                        "rows": norm_rows,
                    }
                )

            # 2. Extract prose blocks excluding blocks overlapping table bboxes
            text_dict = fitz_page.get_text("dict")
            page_elements: List[Dict[str, Any]] = list(table_items)

            for block in text_dict.get("blocks", []):
                if block.get("type") != 0:
                    continue
                bbox = tuple(block.get("bbox", (0, 0, 0, 0)))
                if any(_bbox_overlap_ratio(bbox, tb) > 0.45 for tb in table_bboxes):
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
                            total_block_chars += len(s_txt.strip())
                            flags = int(span.get("flags", 0))
                            font_name = str(span.get("font", "")).lower()
                            if (flags & 16) or "bold" in font_name:
                                bold_chars += len(s_txt.strip())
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

                level = 1
                if avg_size >= body_font * 1.45:
                    level = 1
                elif avg_size >= body_font * 1.2:
                    level = 2
                else:
                    level = 3

                page_elements.append(
                    {
                        "kind": "heading" if is_heading else "prose",
                        "y0": float(bbox[1]),
                        "x0": float(bbox[0]),
                        "text": block_text,
                        "level": level,
                    }
                )

            # Sort page elements top-to-bottom, left-to-right
            page_elements.sort(key=lambda el: (round(el["y0"], 1), el.get("x0", 0.0)))

            last_prose_caption: Optional[str] = None
            for el in page_elements:
                if el["kind"] == "heading":
                    lvl = el["level"]
                    heading_text = el["text"]
                    while heading_stack and heading_stack[-1][0] >= lvl:
                        heading_stack.pop()
                    heading_stack.append((lvl, heading_text))
                    outline.append(
                        {"title": heading_text, "level": lvl, "page": page_num}
                    )
                    last_prose_caption = heading_text
                elif el["kind"] == "prose":
                    prose_paragraphs.append(
                        {
                            "text": el["text"],
                            "sectionPath": current_section_path(),
                            "page": page_num,
                        }
                    )
                    if len(el["text"]) <= 110:
                        last_prose_caption = el["text"]
                elif el["kind"] == "table":
                    # Flush preceding prose before emitting table chunk so reading order stays clean
                    if prose_paragraphs:
                        raw_chunks.extend(split_prose_paragraphs(prose_paragraphs))
                        prose_paragraphs = []
                    table_count += 1
                    caption = last_prose_caption or f"Table {table_count}"
                    raw_chunks.extend(
                        chunk_table_rows(
                            el["rows"],
                            section_path=current_section_path(),
                            page_start=page_num,
                            page_end=page_num,
                            table_title=caption,
                        )
                    )
                    last_prose_caption = None

    if prose_paragraphs:
        raw_chunks.extend(split_prose_paragraphs(prose_paragraphs))

    doc.close()

    for idx, ch in enumerate(raw_chunks):
        ch["chunkIndex"] = idx

    return {
        "pageCount": page_count,
        "tableCount": table_count,
        "isScannedPdf": False,
        "warning": None,
        "outline": outline[:80],
        "chunks": raw_chunks,
    }
