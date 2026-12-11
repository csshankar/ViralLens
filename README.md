# ViralLens — Private, Grounded, Version-Aware Document Q&A

ViralLens is a full-stack document intelligence and Q&A workspace (`Next.js` + `Tailwind CSS` frontend, `Express` backend, `FastAPI` Python table-aware parser, `PostgreSQL + pgvector` on Neon or Docker, `Gemini` or local `Ollama` embeddings, and `Gemini` synthesis) built for high-trust queries where citations, version currency, and verified deletion matter.

---

## Key Guarantees

- **Zero-Hallucination Grounding & Citations**: Every factual claim requires inline citations (`[1]`, `[2]`) backed by active document chunks (title, version, page range, section path, and verbatim excerpt/table). Insufficient retrieval evidence triggers an explicit abstention before the LLM is called, and responses with zero valid citations are withheld.
- **Strict Per-User Privacy**: `httpOnly` cookie-backed JWT sessions, same-origin checks on mutating requests, per-user disk storage (`storage/users/<userId>/...` with path-traversal guards), and `user_id` scoping enforced in every SQL, vector, and full-text query.
- **Atomic Document Versioning**: Uploading a replacement version transactionally supersedes prior versions (`is_active = false`, `status = 'superseded'`) and deactivates old chunks before ingestion completes, backed by a partial unique index (`uniq_active_version_per_doc`).
- **Table-Aware PDF & Office Parsing**: Supports `.pdf`, `.docx`, `.xlsx`, `.csv`, `.md`, and `.txt` (up to 50 MB). Preserves bordered and borderless PDF tables as Markdown tables with repeated headers across splits and deduplicates table regions from prose.
- **Document Discovery**: Generates document type classification, summary, key topics, clickable section outlines, and starter questions (`GeminiLlmProvider` with deterministic heuristic fallback).
- **Verified Hard Delete**: Permanently purges database rows (`document_chunks`, `document_versions`, `documents`), disk files, and scrubs quoted excerpts from stored `messages.citations` JSONB (`[Source permanently deleted by user]`), returning a structured `HardDeleteReceipt`.
- **BYOK Gemini API Key, Dark Mode & Live Health Diagnostics**: Users can supply their own Gemini key via Settings (`X-Gemini-Api-Key` stored in browser `localStorage`), switch between System/Light/Dark themes, and run a live `Test Key & Quota` check (`/api/health?verify=1`) covering Database, Parser, Embeddings, and Chat LLM.

---

## How to Run It

### Prerequisites

- **Node.js** 20+ and **npm**
- **Python** 3.11+
- **PostgreSQL 16 + `pgvector`**: **Neon Postgres** (`DATABASE_URL` / `DATABASE_URL_UNPOOLED`) **or** **Docker Desktop** (for local `pgvector/pgvector:pg16`)
- **AI Provider**:
  - **Cloud / Production (Default)**: `GEMINI_API_KEY` (`EMBEDDING_PROVIDER=gemini` using `gemini-embedding-001` at 768 dims, `LLM_PROVIDER=gemini` using `gemini-3.5-flash-lite`) — or users can enter their own BYOK key in Settings
  - **Local (Optional)**: **Ollama** (`EMBEDDING_PROVIDER=ollama` with `embeddinggemma`, and optionally `LLM_PROVIDER=ollama`)

### Deploying on Vercel Services + Neon

`vercel.json` configures three Vercel services (`web`, `api`, `parser`) under one domain with an internal service binding (`PARSER_URL` from `api` -> `parser`).

Required Vercel Environment Variables:
- `DATABASE_URL` (Neon pooled connection string; `sslmode` is normalized to `verify-full` automatically)
- `DATABASE_URL_UNPOOLED` (optional, recommended for `runMigrations`)
- `GEMINI_API_KEY` (server fallback key; users may also supply a BYOK key in Settings)
- `JWT_SECRET` (strong random secret, 16+ chars)
- `EMBEDDING_PROVIDER=gemini` and `LLM_PROVIDER=gemini`
- **Do NOT set `PARSER_URL` manually in Vercel Environment Variables** — Vercel injects it automatically from the `parser` service binding in `vercel.json`. Setting `PARSER_URL=http://127.0.0.1:8001` will break production PDF uploads with `fetch failed`.

### Option A: One-Command Start (Recommended)

1. **Install Node dependencies** (first time only):
   ```powershell
   npm install
   ```
2. **Configure environment** (first time only):
   ```powershell
   Copy-Item .env.example .env
   ```
   Edit `.env` and set:
   - `GEMINI_API_KEY` (or set `LLM_PROVIDER=ollama` and pull `OLLAMA_CHAT_MODEL` for 100% local Q&A)
   - `JWT_SECRET` (at least 16 characters; use a strong random secret outside dev)
3. **Start everything with one command**:
   ```powershell
   npm start
   ```
   `scripts/start.mjs` automatically:
   - Creates `.env` from `.env.example` if missing
   - Starts `virallens_postgres` (`docker compose up -d`) and waits for port `5432`
   - Starts `ollama serve` if not already running and pulls `OLLAMA_EMBED_MODEL` (`embeddinggemma`) if missing
   - Creates `apps/parser/.venv` and installs `apps/parser/requirements.txt` if missing
   - Builds `@virallens/shared` and runs `npm run db:migrate`
   - Launches **Parser** (`http://127.0.0.1:8001`), **API** (`http://localhost:4000`), and **Web UI** (`http://localhost:3000`)

Open **`http://localhost:3000`** in your browser. Press `Ctrl+C` to stop the services started by the launcher.

### Option B: Manual Per-Service Setup

1. `Copy-Item .env.example .env` and update `.env`.
2. `docker compose up -d`
3. `ollama pull embeddinggemma`
4. `npm install`
5. `python -m venv apps\parser\.venv && apps\parser\.venv\Scripts\pip install -r apps\parser\requirements.txt`
6. `npm run build --workspace=packages/shared && npm run db:migrate`
7. Start each service in its own terminal:
   - Parser: `apps\parser\.venv\Scripts\uvicorn main:app --app-dir apps\parser --host 127.0.0.1 --port 8001`
   - API: `npm run dev:api`
   - Web: `npm run dev:web`

### Running Tests & Typechecks

```powershell
# TypeScript typecheck across shared, api, and web
npm run typecheck

# API unit tests (citation verification & fallback intelligence)
npm test

# Full PostgreSQL + pgvector integration tests (requires running DB)
$env:RUN_DB_TESTS="true"; npm test

# Python parser tests
apps\parser\.venv\Scripts\python -m pytest apps\parser\tests -c apps\parser\pytest.ini -v
```

---

## How It Works

```text
+--------------------+      HTTP + Cookie JWT      +-------------------------+
|   Next.js Web UI   | <-------------------------> |    Express API (:4000)  |
|   (localhost:3000) |                             |                         |
+--------------------+                             |  - IngestionService     |
                                                   |  - RetrievalService     |
         +-----------------------------------------+  - QaService            |
         |                      |                  |  - DeletionService      |
         v                      v                  +----+---------------+----+
+-----------------+   +-------------------+             |               |
| FastAPI Parser  |   | Ollama (:11434)   |             v               v
| (127.0.0.1:8001)|   | embeddinggemma    |   +----------------+  +-----------+
| PyMuPDF +       |   | 768-dim vectors   |   | PostgreSQL 16  |  | Gemini    |
| pdfplumber      |   +-------------------+   | + pgvector     |  | API       |
+-----------------+                           | (HNSW + GIN)   |  +-----------+
                                              +----------------+
```

### 1. Document Parsing & Table-Aware Chunking (`apps/parser`)
- **PDF extraction (`extractors/pdf_extractor.py`)**:
  - Scans page character counts and image counts to detect **scanned / image-only PDFs** (`isScannedPdf`) and fails cleanly instead of indexing empty content.
  - Detects **ruled tables** via `pdfplumber` line strategies first, falling back to text-aligned tables only when cell length and density heuristics (`_is_plausible_text_table`) confirm it is not multi-column prose.
  - Tracks table bounding boxes and skips overlapping PyMuPDF text spans (`_bbox_overlap_ratio`) so tabular numbers are never duplicated as garbled prose.
  - Infers heading hierarchy from median body font size across pages to attach `sectionPath` and build the clickable document outline.
- **Table & prose chunking (`extractors/table_utils.py`)**:
  - Normalizes tables to Markdown and splits large tables at `max_tokens = 850` **only on row boundaries**, repeating the header row and `[Section | Table | Page]` context in every sub-chunk.
  - Supports `.docx`, `.xlsx`, `.csv`, `.md`, and `.txt` in `extractors/office_extractor.py`.

### 2. Local Embeddings & Atomic Versioning (`apps/api/src/services/ingestionService.ts`)
- Files are copied into private per-user directories (`storage/users/<userId>/<documentId>/<versionId>/<sanitizedName>`) with SHA-256 hashing and root containment checks (`StorageService.assertWithinRoot`).
- Chunks are embedded locally in batches of 16 via `OllamaEmbeddingProvider` (`embeddinggemma`, 768 dimensions) using EmbeddingGemma task prefixes (`title: none | text: ...` for indexing, `task: search result | query: ...` for queries).
- When uploading a new version of an existing document, a DB transaction immediately marks prior active versions `superseded`, sets `is_active = false` on all old versions/chunks, and clears `active_version_id` *before* parsing/embedding begins—so stale answers can never leak mid-ingestion. Once ready, the new chunks and version become active inside one transaction.

### 3. Hybrid Retrieval & Citation Verification (`retrievalService.ts`, `qaService.ts`)
- **Hybrid RRF search**: Retrieves the top 25 cosine-similarity chunks (`pgvector` HNSW index on `is_active = true`) and top 25 English full-text matches (`tsvector` GIN index via `websearch_to_tsquery`) scoped strictly to `user_id` + `is_active = true` + optional `documentIds`/`docTypes` filters, then merges them using **Reciprocal Rank Fusion** (`1 / (60 + rank)`).
- **Pre-LLM abstention gate**: If zero chunks return, or if `max(similarityScore) < MIN_RETRIEVAL_SCORE` (`0.22`) with zero lexical hits, ViralLens refuses to call the LLM and returns `insufficient_evidence`.
- **Post-LLM citation verification**: `GeminiLlmProvider` uses structured JSON output (`responseSchema`). `QaService.verifyCitations` inspects inline `[N]` markers and `citedSourceNumbers`, strips invalid out-of-range references, re-numbers valid citations sequentially `[1..k]`, and converts any non-abstaining answer with zero surviving valid citations into `insufficient_evidence`.

### 4. Verified Hard Delete (`deletionService.ts`)
- `hardDeleteDocument` locks the document row (`FOR UPDATE`), deletes `document_chunks`, `document_versions`, and `documents`, rewrites `citations` JSONB in matching `messages` to strip quoted excerpts, and deletes the document directory on disk—returning counts of purged versions, chunks, files, and scrubbed messages.

---

## Decisions & Trade-Offs

| Decision | Alternative Considered | Why Chosen & Trade-Off |
| :--- | :--- | :--- |
| **PostgreSQL (`pgvector` + `tsvector`) as single store** | Separate vector DB (Qdrant/Pinecone) + SQL DB | Keeps user isolation, versioning (`is_active`), full-text search, HNSW vectors, and hard-delete scrubbing in single ACID transactions with zero sync drift. Trade-off: vertical single-node Postgres scaling and HNSW RAM overhead at massive scale. |
| **Separate Python FastAPI parser worker** | Pure Node.js parsing (`pdf-parse`, `pdfjs-dist`) | Python's `PyMuPDF` + `pdfplumber` + `openpyxl` give accurate table geometry and bounding-box prose deduplication. Trade-off: extra local HTTP hop (`120s` timeout) and Python venv dependency. |
| **Local Ollama embeddings + Cloud Gemini synthesis (configurable)** | 100% Cloud (OpenAI/Gemini embeddings) or 100% Local LLM | Embeddings stay 100% local on user hardware (`embeddinggemma` uses ~681 MB VRAM, leaving ~3.14 GB free on a 4 GB RTX 2050) while Gemini handles multi-chunk synthesis and structured JSON output. Trade-off: retrieved top-8 excerpts are sent to Gemini unless `LLM_PROVIDER=ollama` is selected. |
| **Synchronous upload ingestion** | Async job queue (Redis + BullMQ worker) | Eliminates Redis/worker ops complexity so the whole app starts in one command and gives immediate upload feedback. Trade-off: large PDFs tie up the upload HTTP request until parsing and embedding finish. |
| **Eager superseding on replacement upload** | Blue/green swap only after new version succeeds | Guarantees an outdated version is never cited once a replacement is submitted. Trade-off: if the new version fails parsing (e.g., scanned PDF), the document temporarily has no active version until a valid file is uploaded. |
| **Non-streaming JSON Q&A responses** | Token-by-token SSE streaming | Allows `verifyCitations` to validate, remap `[N]` markers, and withhold ungrounded claims *before* any token reaches the UI. Trade-off: slightly higher perceived latency (waiting for full LLM completion). |
| **Cookie-backed `httpOnly` JWT + Same-Origin guard** | LocalStorage bearer tokens or OAuth/OIDC | Protects tokens from XSS and works cleanly for single-node local deployments. Trade-off: requires matching `CORS_ORIGIN` and `COOKIE_SECURE` configuration if frontend and API are hosted on separate domains. |

---

## What We Chose Not to Build (and Why)

1. **OCR Pipeline (Tesseract / Vision LLM) for Scanned PDFs**: Instead of bundling heavy OCR binaries or guessing over poor scans, `pdf_extractor.py` detects image-only PDFs and fails with a clear warning. This avoids silent retrieval corruption and keeps the parser fast and lightweight.
2. **Async Background Queue & Progress WebSockets**: Avoided adding Redis/Celery/BullMQ so the local stack stays self-contained (`Docker Postgres + Ollama + Node + Python`).
3. **Multi-User Workspaces, Document Sharing & RBAC**: Enforced strict per-user ownership (`user_id` in every query and file path) rather than shared ACLs, making privacy boundaries and hard-delete scrubbing simple and verifiable.
4. **Live PDF Bounding-Box Highlighting / Rendered Page Viewer**: The `SourceInspector` displays verbatim excerpts, Markdown tables, version, page range, and section path rather than embedding a heavy PDF canvas renderer and coordinate mapper.
5. **Dynamic Embedding Model Hot-Swapping**: `document_chunks.embedding` is fixed at `vector(768)` in `001_init.sql` to support a single HNSW index; switching to a different dimension model requires re-embedding active documents.
6. **Production Cloud Infra (S3, KMS Encryption, Rate Limiter, Reverse Proxy)**: Built for local-first / self-hosted execution rather than multi-region cloud deployment.

---

## Biggest Risks in This Product

1. **Privacy Expectation vs. Cloud LLM Gap**: Document storage and embeddings are local, **but** with default `LLM_PROVIDER=gemini`, the top-8 retrieved chunks and document metadata are sent to Google's Gemini API during ingestion intelligence and Q&A. Users assuming air-gapped privacy must explicitly set `LLM_PROVIDER=ollama` (and note that `OllamaLlmProvider.generateDocumentIntelligence` currently falls back to heuristic metadata rather than calling Ollama chat).
2. **External Model & API Churn**: Provider models deprecate or break upstream (for example, `gemini-2.5-flash` returning `404` for new keys requiring `gemini-3.5-flash-lite`, or HuggingFace Ollama tags failing GGUF pulls). Because embedding dimensions (`768`) are baked into the Postgres schema, changing embedding models later requires a migration and full re-indexing.
3. **Silent Retrieval Misses vs. False Abstention**: Retrieval accuracy hinges on `MIN_RETRIEVAL_SCORE` (`0.22`), `websearch_to_tsquery('english', ...)`, and chunk boundaries. Non-English documents, synonyms not captured by top-25 cosine/FTS, or complex borderless multi-page PDF tables can cause `insufficient_evidence` false negatives or incomplete table rows.
4. **Synchronous Upload Timeouts & Memory Exhaustion**: Uploading a 50 MB dense PDF runs synchronous parsing (`120s` HTTP timeout in `HttpParserClient`) and Ollama batch embedding inside a single request, risking HTTP timeouts or OOM on constrained machines.
5. **Secret Hygiene & Unencrypted Disk Storage**: `.env.example` provides a default dev `JWT_SECRET`, and uploaded files in `STORAGE_ROOT` are stored unencrypted on the host filesystem. Deploying outside localhost without rotating `JWT_SECRET`, enabling `COOKIE_SECURE=true`, and adding disk/volume encryption exposes user files.
6. **Incomplete External Erasure on Hard Delete**: `DeletionService` guarantees complete local erasure across PostgreSQL, vectors, disk, and chat history, but cannot purge text previously sent in prompts to third-party LLM providers.
