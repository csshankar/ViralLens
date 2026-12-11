from __future__ import annotations

import base64
import os
import tempfile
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
    file_path: Optional[str] = None
    file_content_base64: Optional[str] = None
    mime_type: Optional[str] = None
    filename: Optional[str] = None


@app.get("/health")
def health():
    return {"status": "ok", "service": "virallens-parser"}


@app.post("/parse")
def parse_document(req: ParseRequest):
    ext = Path(req.filename or req.file_path or "").suffix.lower()
    if ext not in {".pdf", ".docx", ".xlsx", ".csv", ".md", ".markdown", ".txt"}:
        raise HTTPException(status_code=400, detail=f"Unsupported file extension: {ext}")

    temp_path: Optional[Path] = None
    if req.file_content_base64 is not None:
        try:
            raw_bytes = base64.b64decode(req.file_content_base64)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid base64 payload: {exc}") from exc
        with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as tmp:
            tmp.write(raw_bytes)
            temp_path = Path(tmp.name)
        target_path = temp_path
    elif req.file_path:
        target_path = Path(req.file_path)
        if not target_path.is_file():
            raise HTTPException(status_code=404, detail="File not found for parsing")
    else:
        raise HTTPException(status_code=400, detail="Either file_path or file_content_base64 is required")

    try:
        if ext == ".pdf":
            return extract_pdf(str(target_path))
        if ext == ".docx":
            return extract_docx(str(target_path))
        if ext == ".xlsx":
            return extract_xlsx(str(target_path))
        if ext == ".csv":
            return extract_csv(str(target_path))
        return extract_text_or_markdown(str(target_path))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Parser failure: {exc}") from exc
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PARSER_PORT", "8001"))
    uvicorn.run("main:app", host="127.0.0.1", port=port, reload=False)
