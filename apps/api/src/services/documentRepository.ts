import {
  DocType,
  DocumentSummary,
  DocumentVersion,
  OutlineItem,
  VersionStatus,
} from "@virallens/shared";
import { query } from "../db/pool";

export interface DocumentRow {
  id: string;
  user_id: string;
  title: string;
  normalized_title: string;
  doc_type: DocType | null;
  summary: string | null;
  key_topics: string[];
  outline: OutlineItem[];
  suggested_questions: string[];
  active_version_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface VersionRow {
  id: string;
  document_id: string;
  user_id: string;
  version_number: number;
  status: VersionStatus;
  is_active: boolean;
  file_name: string;
  mime_type: string;
  file_size: string | number;
  file_hash: string;
  storage_path: string;
  page_count: number | null;
  table_count: number | null;
  error_message: string | null;
  superseded_at: Date | null;
  created_at: Date;
}

export function mapVersion(row: VersionRow): DocumentVersion {
  return {
    id: row.id,
    documentId: row.document_id,
    versionNumber: row.version_number,
    status: row.status,
    isActive: row.is_active,
    fileName: row.file_name,
    mimeType: row.mime_type,
    fileSize: Number(row.file_size),
    fileHash: row.file_hash,
    pageCount: row.page_count,
    tableCount: row.table_count,
    errorMessage: row.error_message,
    supersededAt: row.superseded_at ? row.superseded_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
  };
}

export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\.[a-z0-9]{1,8}$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export class DocumentRepository {
  async listDocuments(
    userId: string,
    filters?: { search?: string; docType?: string }
  ): Promise<DocumentSummary[]> {
    const conditions = ["d.user_id = $1"];
    const params: unknown[] = [userId];

    if (filters?.docType && filters.docType !== "all") {
      params.push(filters.docType);
      conditions.push(`d.doc_type = $${params.length}`);
    }

    if (filters?.search && filters.search.trim()) {
      params.push(`%${filters.search.trim().toLowerCase()}%`);
      conditions.push(
        `(LOWER(d.title) LIKE $${params.length} OR LOWER(COALESCE(d.summary, '')) LIKE $${params.length})`
      );
    }

    const docs = await query<DocumentRow>(
      `SELECT * FROM documents d WHERE ${conditions.join(" AND ")} ORDER BY d.updated_at DESC`,
      params
    );

    if (docs.length === 0) return [];

    const docIds = docs.map((d) => d.id);
    const versions = await query<VersionRow>(
      `SELECT * FROM document_versions WHERE user_id = $1 AND document_id = ANY($2::uuid[]) ORDER BY version_number DESC`,
      [userId, docIds]
    );

    const byDoc = new Map<string, VersionRow[]>();
    for (const v of versions) {
      const arr = byDoc.get(v.document_id) || [];
      arr.push(v);
      byDoc.set(v.document_id, arr);
    }

    return docs.map((d) => {
      const vers = byDoc.get(d.id) || [];
      const active = vers.find((v) => v.is_active) || null;
      const latest = vers[0] || null;
      return {
        id: d.id,
        title: d.title,
        docType: d.doc_type,
        summary: d.summary,
        keyTopics: Array.isArray(d.key_topics) ? d.key_topics : [],
        outline: Array.isArray(d.outline) ? d.outline : [],
        suggestedQuestions: Array.isArray(d.suggested_questions)
          ? d.suggested_questions
          : [],
        activeVersion: active ? mapVersion(active) : null,
        latestVersion: latest ? mapVersion(latest) : null,
        versionCount: vers.length,
        createdAt: d.created_at.toISOString(),
        updatedAt: d.updated_at.toISOString(),
      };
    });
  }

  async getDocumentWithVersions(
    userId: string,
    documentId: string
  ): Promise<{ document: DocumentSummary; versions: DocumentVersion[] } | null> {
    const docs = await query<DocumentRow>(
      `SELECT * FROM documents WHERE id = $1 AND user_id = $2`,
      [documentId, userId]
    );
    if (docs.length === 0) return null;

    const d = docs[0];
    const vers = await query<VersionRow>(
      `SELECT * FROM document_versions WHERE document_id = $1 AND user_id = $2 ORDER BY version_number DESC`,
      [documentId, userId]
    );
    const active = vers.find((v) => v.is_active) || null;
    const latest = vers[0] || null;

    return {
      document: {
        id: d.id,
        title: d.title,
        docType: d.doc_type,
        summary: d.summary,
        keyTopics: Array.isArray(d.key_topics) ? d.key_topics : [],
        outline: Array.isArray(d.outline) ? d.outline : [],
        suggestedQuestions: Array.isArray(d.suggested_questions)
          ? d.suggested_questions
          : [],
        activeVersion: active ? mapVersion(active) : null,
        latestVersion: latest ? mapVersion(latest) : null,
        versionCount: vers.length,
        createdAt: d.created_at.toISOString(),
        updatedAt: d.updated_at.toISOString(),
      },
      versions: vers.map(mapVersion),
    };
  }

  async findByNormalizedTitle(
    userId: string,
    rawTitle: string
  ): Promise<DocumentSummary | null> {
    const norm = normalizeTitle(rawTitle);
    const rows = await query<DocumentRow>(
      `SELECT * FROM documents WHERE user_id = $1 AND normalized_title = $2 ORDER BY updated_at DESC LIMIT 1`,
      [userId, norm]
    );
    if (rows.length === 0) return null;
    const detail = await this.getDocumentWithVersions(userId, rows[0].id);
    return detail ? detail.document : null;
  }

  async getVersionForDownload(
    userId: string,
    documentId: string,
    versionId: string
  ): Promise<VersionRow | null> {
    const rows = await query<VersionRow>(
      `SELECT * FROM document_versions WHERE id = $1 AND document_id = $2 AND user_id = $3`,
      [versionId, documentId, userId]
    );
    return rows[0] || null;
  }
}
