import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DocumentSummary } from "@virallens/shared";
import { withTransaction, query } from "../db/pool";
import { EmbeddingProvider } from "../providers/embedding";
import { LlmProvider } from "../providers/llm";
import { DocumentRepository, normalizeTitle } from "./documentRepository";
import { ParserClient } from "./parserClient";
import { StorageService } from "./storageService";

export interface UploadedFileInput {
  tempPath: string;
  originalName: string;
  mimeType: string;
  size: number;
}

function toPgVector(vec: number[]): string {
  return `[${vec.join(",")}]`;
}

export class IngestionService {
  constructor(
    private readonly parser: ParserClient,
    private readonly embeddings: EmbeddingProvider,
    private readonly llm: LlmProvider,
    private readonly storage: StorageService,
    private readonly repo: DocumentRepository
  ) {}

  async createDocumentAndIngest(
    userId: string,
    titleInput: string | undefined,
    file: UploadedFileInput
  ): Promise<DocumentSummary> {
    const title = (titleInput && titleInput.trim()) || path.parse(file.originalName).name;
    const documentId = crypto.randomUUID();
    const versionId = crypto.randomUUID();

    const saved = await this.storage.savePrivateFile(
      file.tempPath,
      userId,
      documentId,
      versionId,
      file.originalName
    );

    await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO documents (id, user_id, title, normalized_title) VALUES ($1, $2, $3, $4)`,
        [documentId, userId, title, normalizeTitle(title)]
      );
      await client.query(
        `INSERT INTO document_versions
         (id, document_id, user_id, version_number, status, is_active, file_name, mime_type, file_size, file_hash, storage_path)
         VALUES ($1, $2, $3, 1, 'processing', false, $4, $5, $6, $7, $8)`,
        [
          versionId,
          documentId,
          userId,
          file.originalName,
          file.mimeType,
          saved.fileSize,
          saved.fileHash,
          saved.storagePath,
        ]
      );
    });

    await this.processVersion({
      userId,
      documentId,
      versionId,
      title,
      fileName: file.originalName,
      mimeType: file.mimeType,
      storagePath: saved.storagePath,
    });

    const detail = await this.repo.getDocumentWithVersions(userId, documentId);
    if (!detail) {
      throw new Error("Document disappeared during ingestion");
    }
    return detail.document;
  }

  async uploadNewVersion(
    userId: string,
    documentId: string,
    file: UploadedFileInput
  ): Promise<DocumentSummary> {
    const existing = await this.repo.getDocumentWithVersions(userId, documentId);
    if (!existing) {
      await fs.promises.unlink(file.tempPath).catch(() => {});
      throw Object.assign(new Error("Document not found"), { statusCode: 404 });
    }

    const versionId = crypto.randomUUID();
    const saved = await this.storage.savePrivateFile(
      file.tempPath,
      userId,
      documentId,
      versionId,
      file.originalName
    );

    await withTransaction(async (client) => {
      // Immediately supersede any active version and deactivate all old chunks
      // so old answers can never leak even while the new version is processing.
      await client.query(
        `UPDATE document_versions
         SET is_active = false,
             status = CASE WHEN status = 'ready' THEN 'superseded' ELSE status END,
             superseded_at = COALESCE(superseded_at, NOW())
         WHERE document_id = $1 AND user_id = $2 AND is_active = true`,
        [documentId, userId]
      );
      await client.query(
        `UPDATE document_chunks SET is_active = false WHERE document_id = $1 AND user_id = $2`,
        [documentId, userId]
      );
      await client.query(
        `UPDATE documents SET active_version_id = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2`,
        [documentId, userId]
      );

      const maxRes = await client.query<{ max_ver: number }>(
        `SELECT COALESCE(MAX(version_number), 0)::int AS max_ver FROM document_versions WHERE document_id = $1`,
        [documentId]
      );
      const nextVersion = (maxRes.rows[0]?.max_ver ?? 0) + 1;

      await client.query(
        `INSERT INTO document_versions
         (id, document_id, user_id, version_number, status, is_active, file_name, mime_type, file_size, file_hash, storage_path)
         VALUES ($1, $2, $3, $4, 'processing', false, $5, $6, $7, $8, $9)`,
        [
          versionId,
          documentId,
          userId,
          nextVersion,
          file.originalName,
          file.mimeType,
          saved.fileSize,
          saved.fileHash,
          saved.storagePath,
        ]
      );
    });

    await this.processVersion({
      userId,
      documentId,
      versionId,
      title: existing.document.title,
      fileName: file.originalName,
      mimeType: file.mimeType,
      storagePath: saved.storagePath,
    });

    const detail = await this.repo.getDocumentWithVersions(userId, documentId);
    if (!detail) {
      throw new Error("Document disappeared during version ingestion");
    }
    return detail.document;
  }

  private async processVersion(params: {
    userId: string;
    documentId: string;
    versionId: string;
    title: string;
    fileName: string;
    mimeType: string;
    storagePath: string;
  }): Promise<void> {
    try {
      const parsed = await this.parser.parseFile({
        filePath: params.storagePath,
        mimeType: params.mimeType,
        filename: params.fileName,
      });

      if (parsed.isScannedPdf || parsed.chunks.length === 0) {
        const message =
          parsed.warning ||
          "No extractable text or tables were found in this document.";
        await query(
          `UPDATE document_versions
           SET status = 'failed', is_active = false, page_count = $1, table_count = $2, error_message = $3
           WHERE id = $4 AND user_id = $5`,
          [
            parsed.pageCount,
            parsed.tableCount,
            message,
            params.versionId,
            params.userId,
          ]
        );
        return;
      }

      const vectors = await this.embeddings.embed(
        parsed.chunks.map((c) => c.content),
        "document"
      );

      const sampleChunks = parsed.chunks.slice(0, 8).map((c) => c.content);
      const intelligence = await this.llm.generateDocumentIntelligence({
        title: params.title,
        fileName: params.fileName,
        outline: parsed.outline,
        sampleChunks,
      });

      await withTransaction(async (client) => {
        // Ensure no other version/chunk of this document remains active
        await client.query(
          `UPDATE document_versions
           SET is_active = false,
               status = CASE WHEN id <> $1 AND status = 'ready' THEN 'superseded' ELSE status END,
               superseded_at = CASE WHEN id <> $1 AND is_active = true THEN COALESCE(superseded_at, NOW()) ELSE superseded_at END
           WHERE document_id = $2 AND user_id = $3 AND id <> $1`,
          [params.versionId, params.documentId, params.userId]
        );
        await client.query(
          `UPDATE document_chunks SET is_active = false WHERE document_id = $1 AND user_id = $2`,
          [params.documentId, params.userId]
        );

        for (let i = 0; i < parsed.chunks.length; i++) {
          const ch = parsed.chunks[i];
          const vec = vectors[i];
          await client.query(
            `INSERT INTO document_chunks
             (document_id, version_id, user_id, is_active, chunk_index, chunk_type, section_path, page_start, page_end, table_title, content, token_count, metadata, embedding)
             VALUES ($1, $2, $3, true, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::vector)`,
            [
              params.documentId,
              params.versionId,
              params.userId,
              ch.chunkIndex,
              ch.chunkType,
              ch.sectionPath,
              ch.pageStart,
              ch.pageEnd,
              ch.tableTitle,
              ch.content,
              ch.tokenCount,
              JSON.stringify(ch.metadata || {}),
              toPgVector(vec),
            ]
          );
        }

        await client.query(
          `UPDATE document_versions
           SET status = 'ready', is_active = true, page_count = $1, table_count = $2, error_message = NULL
           WHERE id = $3 AND user_id = $4`,
          [
            parsed.pageCount,
            parsed.tableCount,
            params.versionId,
            params.userId,
          ]
        );

        await client.query(
          `UPDATE documents
           SET active_version_id = $1,
               doc_type = $2,
               summary = $3,
               key_topics = $4::jsonb,
               outline = $5::jsonb,
               suggested_questions = $6::jsonb,
               updated_at = NOW()
           WHERE id = $7 AND user_id = $8`,
          [
            params.versionId,
            intelligence.docType,
            intelligence.summary,
            JSON.stringify(intelligence.keyTopics),
            JSON.stringify(parsed.outline),
            JSON.stringify(intelligence.suggestedQuestions),
            params.documentId,
            params.userId,
          ]
        );
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Document processing failed";
      await query(
        `UPDATE document_versions SET status = 'failed', is_active = false, error_message = $1 WHERE id = $2 AND user_id = $3`,
        [msg, params.versionId, params.userId]
      );
    }
  }
}
