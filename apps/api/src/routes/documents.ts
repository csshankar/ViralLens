import fs from "node:fs";
import path from "node:path";
import { RequestHandler, Router } from "express";
import multer from "multer";
import { z } from "zod";
import { env } from "../config/env";
import { query } from "../db/pool";
import { AuthenticatedRequest, requireAuth } from "../middleware/auth";
import { DeletionService } from "../services/deletionService";
import { DocumentRepository } from "../services/documentRepository";
import { IngestionService } from "../services/ingestionService";
import { StorageService, sanitizeFilename } from "../services/storageService";

const ALLOWED_EXTENSIONS = new Set([".pdf", ".docx", ".xlsx", ".csv", ".md", ".markdown", ".txt"]);
const UuidSchema = z.string().uuid();

function parseUuid(raw: unknown, label: string): string {
  const parsed = UuidSchema.safeParse(raw);
  if (!parsed.success) throw Object.assign(new Error(`Invalid ${label}`), { statusCode: 400 });
  return parsed.data;
}

export function createDocumentsRouter(deps: {
  repo: DocumentRepository;
  ingestion: IngestionService;
  deletion: DeletionService;
  storage: StorageService;
}): Router {
  const router = Router();
  const tmpDir = path.resolve(env.STORAGE_ROOT, "tmp");
  fs.mkdirSync(tmpDir, { recursive: true });

  const upload = multer({
    dest: tmpDir,
    limits: { fileSize: 50 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        cb(
          Object.assign(
            new Error(`Unsupported file type "${ext}". Allowed: PDF, DOCX, XLSX, CSV, MD, TXT.`),
            { statusCode: 400 }
          )
        );
        return;
      }
      cb(null, true);
    },
  });

  const handleUpload = (isVersionRoute: boolean): RequestHandler => async (req: AuthenticatedRequest, res, next) => {
    try {
      const targetId = isVersionRoute
        ? parseUuid(req.params.id, "document ID")
        : typeof req.body?.replaceDocumentId === "string" && req.body.replaceDocumentId.trim()
        ? parseUuid(req.body.replaceDocumentId.trim(), "document ID")
        : undefined;

      if (!req.file) {
        res.status(400).json({ error: "No file uploaded" });
        return;
      }

      const fileInput = {
        tempPath: req.file.path,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        size: req.file.size,
      };
      const title = typeof req.body?.title === "string" ? req.body.title : undefined;
      const geminiApiKey = req.header("x-gemini-api-key") || undefined;
      const document = targetId
        ? await deps.ingestion.uploadNewVersion(req.user!.id, targetId, fileInput, geminiApiKey)
        : await deps.ingestion.createDocumentAndIngest(req.user!.id, title, fileInput, geminiApiKey);
      res.status(201).json({ document });
    } catch (err) {
      if (req.file?.path) await fs.promises.unlink(req.file.path).catch(() => {});
      next(err);
    }
  };

  router.use(requireAuth);

  router.get("/", async (req: AuthenticatedRequest, res, next) => {
    try {
      const documents = await deps.repo.listDocuments(req.user!.id, {
        search: typeof req.query.search === "string" ? req.query.search : undefined,
        docType: typeof req.query.docType === "string" ? req.query.docType : undefined,
      });
      res.json({ documents });
    } catch (err) {
      next(err);
    }
  });

  router.get("/check-duplicate", async (req: AuthenticatedRequest, res, next) => {
    try {
      const title = typeof req.query.title === "string" ? req.query.title.trim() : "";
      res.json({ match: title ? await deps.repo.findByNormalizedTitle(req.user!.id, title) : null });
    } catch (err) {
      next(err);
    }
  });

  router.post("/upload", upload.single("file"), handleUpload(false));
  router.post("/:id/versions", upload.single("file"), handleUpload(true));

  router.get("/:id", async (req: AuthenticatedRequest, res, next) => {
    try {
      const detail = await deps.repo.getDocumentWithVersions(req.user!.id, parseUuid(req.params.id, "document ID"));
      if (!detail) {
        res.status(404).json({ error: "Document not found" });
        return;
      }
      res.json(detail);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/chunks", async (req: AuthenticatedRequest, res, next) => {
    try {
      const docId = parseUuid(req.params.id, "document ID");
      const pageParam = req.query.page ? Number(req.query.page) : null;
      const rows = await query<{
        id: string;
        chunk_index: number;
        chunk_type: string;
        section_path: string | null;
        page_start: number | null;
        page_end: number | null;
        table_title: string | null;
        content: string;
      }>(
        `SELECT id, chunk_index, chunk_type, section_path, page_start, page_end, table_title, content
         FROM document_chunks
         WHERE document_id = $1 AND user_id = $2 AND is_active = true
           AND ($3::int IS NULL OR (page_start <= $3 AND COALESCE(page_end, page_start) >= $3))
         ORDER BY chunk_index ASC LIMIT 40`,
        [docId, req.user!.id, pageParam && Number.isInteger(pageParam) ? pageParam : null]
      );
      res.json({
        chunks: rows.map((r) => ({
          id: r.id,
          chunkIndex: r.chunk_index,
          chunkType: r.chunk_type,
          sectionPath: r.section_path,
          pageStart: r.page_start,
          pageEnd: r.page_end,
          tableTitle: r.table_title,
          content: r.content,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/versions/:versionId/file", async (req: AuthenticatedRequest, res, next) => {
    try {
      const version = await deps.repo.getVersionForDownload(
        req.user!.id,
        parseUuid(req.params.id, "ID"),
        parseUuid(req.params.versionId, "ID")
      );
      if (!version || !deps.storage.fileExists(version.storage_path)) {
        res.status(404).json({ error: "File not found" });
        return;
      }
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, no-store");
      res.download(version.storage_path, sanitizeFilename(version.file_name));
    } catch (err) {
      next(err);
    }
  });

  router.delete("/:id", async (req: AuthenticatedRequest, res, next) => {
    try {
      res.json(await deps.deletion.hardDeleteDocument(req.user!.id, parseUuid(req.params.id, "document ID")));
    } catch (err) {
      next(err);
    }
  });

  router.delete("/:id/versions/:versionId", async (req: AuthenticatedRequest, res, next) => {
    try {
      res.json(
        await deps.deletion.hardDeleteVersion(
          req.user!.id,
          parseUuid(req.params.id, "ID"),
          parseUuid(req.params.versionId, "ID")
        )
      );
    } catch (err) {
      next(err);
    }
  });

  return router;
}
