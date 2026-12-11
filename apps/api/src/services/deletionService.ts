import { HardDeleteReceipt } from "@virallens/shared";
import { PoolClient } from "pg";
import { withTransaction } from "../db/pool";
import { StorageService } from "./storageService";

export class DeletionService {
  constructor(private readonly storage: StorageService) {}

  private async scrubCitations(
    client: PoolClient,
    userId: string,
    matchKey: "documentId" | "versionId",
    matchId: string,
    placeholder: string
  ): Promise<number> {
    const res = await client.query(
      `UPDATE messages m
       SET citations = (
         SELECT COALESCE(
           jsonb_agg(
             CASE
               WHEN elem->>$3 = $4 THEN
                 jsonb_set(
                   jsonb_set(
                     jsonb_set(
                       jsonb_set(
                         elem || '{"chunkId":null,"versionId":null,"tableTitle":null,"deleted":true}'::jsonb,
                         '{excerpt}', to_jsonb($5::text)
                       ),
                       '{documentId}', CASE WHEN $3 = 'documentId' THEN 'null'::jsonb ELSE COALESCE(elem->'documentId', 'null'::jsonb) END
                     ),
                     '{versionNumber}', CASE WHEN $3 = 'documentId' THEN 'null'::jsonb ELSE COALESCE(elem->'versionNumber', 'null'::jsonb) END
                   ),
                   '{documentTitle}', CASE WHEN $3 = 'documentId' THEN '"[Deleted document]"'::jsonb ELSE COALESCE(elem->'documentTitle', '"[Deleted document]"'::jsonb) END
                 )
                 || CASE WHEN $3 = 'documentId' THEN '{"sectionPath":null}'::jsonb ELSE '{}'::jsonb END
               ELSE elem
             END
           ),
           '[]'::jsonb
         )
         FROM jsonb_array_elements(m.citations) AS elem
       )
       WHERE m.user_id = $1 AND m.citations @> $2::jsonb`,
      [userId, JSON.stringify([{ [matchKey]: matchId }]), matchKey, matchId, placeholder]
    );
    return res.rowCount ?? 0;
  }

  async hardDeleteDocument(userId: string, documentId: string): Promise<HardDeleteReceipt> {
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
      await client.query(`DELETE FROM documents WHERE id = $1 AND user_id = $2`, [documentId, userId]);

      const scrubbedMessages = await this.scrubCitations(
        client,
        userId,
        "documentId",
        documentId,
        "[Source permanently deleted by user]"
      );

      return {
        purgedVersions: verRes.rowCount ?? 0,
        purgedChunks: chunkRes.rowCount ?? 0,
        scrubbedMessages,
      };
    });

    const purgedFiles = await this.storage.deleteDocumentDir(userId, documentId);
    return { deleted: true, documentId, ...dbResult, purgedFiles };
  }

  async hardDeleteVersion(
    userId: string,
    documentId: string,
    versionId: string
  ): Promise<{ deleted: true; purgedChunks: number; purgedFiles: number; scrubbedMessages: number }> {
    const dbResult = await withTransaction(async (client) => {
      const versions = await client.query<{ id: string; is_active: boolean }>(
        `SELECT id, is_active FROM document_versions WHERE document_id = $1 AND user_id = $2 FOR UPDATE`,
        [documentId, userId]
      );
      const target = versions.rows.find((v) => v.id === versionId);
      if (!target) throw Object.assign(new Error("Version not found"), { statusCode: 404 });
      if (versions.rows.length <= 1) {
        throw Object.assign(new Error("Cannot delete the only version; delete the document instead."), {
          statusCode: 400,
        });
      }
      if (target.is_active) {
        throw Object.assign(
          new Error("Cannot delete the active version directly; upload a replacement version or delete the document."),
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

      const scrubbedMessages = await this.scrubCitations(
        client,
        userId,
        "versionId",
        versionId,
        "[Source version permanently deleted by user]"
      );
      return { purgedChunks: chunkRes.rowCount ?? 0, scrubbedMessages };
    });

    const purgedFiles = await this.storage.deleteVersionDir(userId, documentId, versionId);
    return { deleted: true, ...dbResult, purgedFiles };
  }
}
