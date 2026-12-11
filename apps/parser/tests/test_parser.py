import base64
from pathlib import Path
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from reportlab.lib.styles import getSampleStyleSheet

from extractors.pdf_extractor import extract_pdf
from extractors.table_utils import chunk_table_rows
from main import ParseRequest, health, parse_document


def test_pdf_extracts_tables_without_prose_duplication(tmp_path: Path):
    pdf_path = tmp_path / "contract_with_table.pdf"
    doc = SimpleDocTemplate(str(pdf_path), pagesize=letter)
    styles = getSampleStyleSheet()

    story = [
        Paragraph("Master Services Agreement", styles["Heading1"]),
        Paragraph(
            "This agreement governs enterprise service levels and termination notice periods.",
            styles["Normal"],
        ),
        Spacer(1, 12),
        Paragraph("Service Tier Pricing Table", styles["Heading2"]),
    ]

    data = [
        ["Tier", "Monthly Fee", "Notice Period", "SLA Uptime"],
        ["Standard", "$1,200", "30 days", "99.5%"],
        ["Enterprise", "$4,800", "60 days", "99.95%"],
    ]
    tbl = Table(data)
    tbl.setStyle(
        TableStyle(
            [
                ("GRID", (0, 0), (-1, -1), 1, colors.black),
                ("BACKGROUND", (0, 0), (-1, 0), colors.lightgrey),
            ]
        )
    )
    story.append(tbl)
    doc.build(story)

    result = extract_pdf(str(pdf_path))
    assert result["isScannedPdf"] is False
    assert result["tableCount"] >= 1

    table_chunks = [c for c in result["chunks"] if c["chunkType"] == "table"]
    prose_chunks = [c for c in result["chunks"] if c["chunkType"] == "prose"]

    assert len(table_chunks) == 1
    assert "| Tier | Monthly Fee | Notice Period | SLA Uptime |" in table_chunks[0]["content"]
    assert "| Enterprise | $4,800 | 60 days | 99.95% |" in table_chunks[0]["content"]

    combined_prose = "\n".join(c["content"] for c in prose_chunks)
    assert "$4,800" not in combined_prose


def test_large_table_splits_with_repeated_headers():
    rows = [["Item", "Code", "Amount"]]
    for i in range(60):
        rows.append([f"Line Item Description {i}", f"SKU-{i:04d}", f"${i * 10}.00"])

    chunks = chunk_table_rows(
        rows,
        section_path="Schedule A",
        page_start=3,
        page_end=3,
        table_title="Fee Schedule",
        max_tokens=220,
    )
    assert len(chunks) > 2
    for ch in chunks:
        assert "| Item | Code | Amount |" in ch["content"]
        assert "| --- | --- | --- |" in ch["content"]


def test_parse_endpoint_handlers_csv_and_markdown(tmp_path: Path):
    assert health()["status"] == "ok"

    csv_file = tmp_path / "rates.csv"
    csv_file.write_text("Plan,Price,Term\nPro,$99,Annual\n", encoding="utf-8")
    body = parse_document(ParseRequest(file_path=str(csv_file), filename="rates.csv"))
    assert body["tableCount"] == 1
    assert "| Plan | Price | Term |" in body["chunks"][0]["content"]

    md_file = tmp_path / "policy.md"
    md_file.write_text(
        "# Security Policy\n\nAll files are private.\n\n| Control | Status |\n| --- | --- |\n| Encryption | Enabled |\n",
        encoding="utf-8",
    )
    md_body = parse_document(ParseRequest(file_path=str(md_file), filename="policy.md"))
    assert md_body["tableCount"] == 1
    assert any(c["chunkType"] == "prose" for c in md_body["chunks"])
    assert any(c["chunkType"] == "table" for c in md_body["chunks"])

    b64_body = parse_document(
        ParseRequest(
            file_content_base64=base64.b64encode(md_file.read_bytes()).decode("ascii"),
            filename="policy.md",
        )
    )
    assert b64_body["tableCount"] == 1
    assert len(b64_body["chunks"]) == len(md_body["chunks"])
