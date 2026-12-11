from __future__ import annotations

import os
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from extractors.office_extractor import (
    extract_csv,
    extract_docx,
    extract_text_or_markdown,
    extract_xlsx,
)
from extractors.pdf_extractor import extract_pdf

app = FastAPI(title="ViralLens Table-Aware Parser", version="1.0.0")


class ParseRequest(BaseModel):
    file_path: str
    mime_type: Optional[str] = None
    filename: Optional[str] = None


@app.get("/health")
def health():
    return {"status": "ok", "service": "virallens-parser"}


@app.post("/parse")
def parse_document(req: ParseRequest):
    path = Path(req.file_path)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="File not found for parsing")

    ext = Path(req.filename or req.file_path).suffix.lower()

    try:
        if ext == ".pdf":
            return extract_pdf(str(path))
        if ext == ".docx":
            return extract_docx(str(path))
        if ext == ".xlsx":
            return extract_xlsx(str(path))
        if ext == ".csv":
            return extract_csv(str(path))
        if ext in {".md", ".markdown", ".txt"}:
            return extract_text_or_markdown(str(path))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Parser failure: {exc}") from exc

    raise HTTPException(status_code=400, detail=f"Unsupported file extension: {ext}")


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PARSER_PORT", "8001"))
    uvicorn.run("main:app", host="127.0.0.1", port=port, reload=False)
