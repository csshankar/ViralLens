import { Citation, HardDeleteReceipt } from "@virallens/shared";
import { withTransaction } from "../db/pool";
import { StorageService } from "./storageService";

interface MessageCitationRow {
  id: string;
  citations: Citation[];
}

export class DeletionService {
  constructor(private readonly storage: StorageService) {}

  async hardDeleteDocument(
    userId: string,
    documentId: string
  ): Promise<HardDeleteReceipt> {
    const dbResult = await withTransaction(async (client) => {
      const docCheck = await client.query<{ id: string }>(
        `SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [documentId, userId]
      );
      if (docCheck.rowCount === 0) {
        throw Object.assign(new Error("Document not found"), { statusCode: 404 });
      }

      const chunkRes = await client.query(
        `DELETE FROM document_chunks WHERE document_id = $1 AND user_id = $2`,
        [documentId, userId]
      );
      const verRes = await client.query(
        `DELETE FROM document_versions WHERE document_id = $1 AND user_id = $2`,
        [documentId, userId]
      );
      await client.query(
        `DELETE FROM documents WHERE id = $1 AND user_id = $2`,
        [documentId, userId]
      );

      // Scrub any stored citation excerpts taken from this deleted document
      const msgRows = await client.query<MessageCitationRow>(
        `SELECT id, citations
         FROM messages
         WHERE user_id = $1
           AND citations @> $2::jsonb`,
        [userId, JSON.stringify([{ documentId }])]
      );

      let scrubbedMessages = 0;
      for (const row of msgRows.rows) {
        const updated = (row.citations || []).map((c) =>
          c.documentId === documentId
            ? {
                ...c,
                chunkId: null,
                documentId: null,
                versionId: null,
                versionNumber: null,
                documentTitle: "[Deleted document]",
                sectionPath: null,
                tableTitle: null,
                excerpt: "[Source permanently deleted by user]",
                deleted: true,
              }
            : c
        );
        await client.query(
          `UPDATE messages SET citations = $1::jsonb WHERE id = $2 AND user_id = $3`,
          [JSON.stringify(updated), row.id, userId]
        );
        scrubbedMessages += 1;
      }

      return {
        purgedVersions: verRes.rowCount ?? 0,
        purgedChunks: chunkRes.rowCount ?? 0,
        scrubbedMessages,
      };
    });

    const purgedFiles = await this.storage.deleteDocumentDir(userId, documentId);

    return {
      deleted: true,
      documentId,
      purgedVersions: dbResult.purgedVersions,
      purgedChunks: dbResult.purgedChunks,
      purgedFiles,
      scrubbedMessages: dbResult.scrubbedMessages,
    };
  }

  async hardDeleteVersion(
    userId: string,
    documentId: string,
    versionId: string
  ): Promise<{
    deleted: true;
    purgedChunks: number;
    purgedFiles: number;
    scrubbedMessages: number;
  }> {
    const dbResult = await withTransaction(async (client) => {
      const versions = await client.query<{ id: string; is_active: boolean }>(
        `SELECT id, is_active FROM document_versions WHERE document_id = $1 AND user_id = $2 FOR UPDATE`,
        [documentId, userId]
      );

      const target = versions.rows.find((v) => v.id === versionId);
      if (!target) {
        throw Object.assign(new Error("Version not found"), { statusCode: 404 });
      }
      if (versions.rows.length <= 1) {
        throw Object.assign(
          new Error("Cannot delete the only version; delete the document instead."),
          { statusCode: 400 }
        );
      }
      if (target.is_active) {
        throw Object.assign(
          new Error(
            "Cannot delete the active version directly; upload a replacement version or delete the document."
          ),
          { statusCode: 400 }
        );
      }

      const chunkRes = await client.query(
        `DELETE FROM document_chunks WHERE version_id = $1 AND document_id = $2 AND user_id = $3`,
        [versionId, documentId, userId]
      );
      await client.query(
        `DELETE FROM document_versions WHERE id = $1 AND document_id = $2 AND user_id = $3`,
        [versionId, documentId, userId]
      );

      const msgRows = await client.query<MessageCitationRow>(
        `SELECT id, citations FROM messages WHERE user_id = $1 AND citations @> $2::jsonb`,
        [userId, JSON.stringify([{ versionId }])]
      );

      let scrubbedMessages = 0;
      for (const row of msgRows.rows) {
        const updated = (row.citations || []).map((c) =>
          c.versionId === versionId
            ? {
                ...c,
                chunkId: null,
                versionId: null,
                tableTitle: null,
                excerpt: "[Source version permanently deleted by user]",
                deleted: true,
              }
            : c
        );
        await client.query(
          `UPDATE messages SET citations = $1::jsonb WHERE id = $2 AND user_id = $3`,
          [JSON.stringify(updated), row.id, userId]
        );
        scrubbedMessages += 1;
      }

      return {
        purgedChunks: chunkRes.rowCount ?? 0,
        scrubbedMessages,
      };
    });

    const purgedFiles = await this.storage.deleteVersionDir(
      userId,
      documentId,
      versionId
    );

    return {
      deleted: true,
      purgedChunks: dbResult.purgedChunks,
      purgedFiles,
      scrubbedMessages: dbResult.scrubbedMessages,
    };
  }
}
