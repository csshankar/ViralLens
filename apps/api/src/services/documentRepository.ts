import {
  DocType,
  DocumentSummary,
  DocumentVersion,
  OutlineItem,
  VersionStatus,
} from "@virallens/shared";
import { query } from "../db/pool";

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
  superseded_at: Date | string | null;
  created_at: Date | string;
}

interface DocumentAggRow {
  id: string;
  title: string;
  doc_type: DocType | null;
  summary: string | null;
  key_topics: string[];
  outline: OutlineItem[];
  suggested_questions: string[];
  created_at: Date;
  updated_at: Date;
  versions_json: VersionRow[] | null;
}

const toIso = (val: Date | string): string =>
  val instanceof Date ? val.toISOString() : new Date(val).toISOString();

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
    supersededAt: row.superseded_at ? toIso(row.superseded_at) : null,
    createdAt: toIso(row.created_at),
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

function mapDocAgg(row: DocumentAggRow): { document: DocumentSummary; versions: DocumentVersion[] } {
  const versions = (row.versions_json || []).map(mapVersion);
  const activeVersion = versions.find((v) => v.isActive) || null;
  const latestVersion = versions[0] || null;
  return {
    document: {
      id: row.id,
      title: row.title,
      docType: row.doc_type,
      summary: row.summary,
      keyTopics: Array.isArray(row.key_topics) ? row.key_topics : [],
      outline: Array.isArray(row.outline) ? row.outline : [],
      suggestedQuestions: Array.isArray(row.suggested_questions) ? row.suggested_questions : [],
      activeVersion,
      latestVersion,
      versionCount: versions.length,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    },
    versions,
  };
}

const DOC_WITH_VERSIONS_SQL = `
  SELECT d.*,
    COALESCE(
      (SELECT json_agg(v ORDER BY v.version_number DESC)
       FROM document_versions v
       WHERE v.document_id = d.id AND v.user_id = d.user_id),
      '[]'::json
    ) AS versions_json
  FROM documents d
`;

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
    if (filters?.search?.trim()) {
      params.push(`%${filters.search.trim().toLowerCase()}%`);
      conditions.push(
        `(LOWER(d.title) LIKE $${params.length} OR LOWER(COALESCE(d.summary, '')) LIKE $${params.length})`
      );
    }

    const rows = await query<DocumentAggRow>(
      `${DOC_WITH_VERSIONS_SQL} WHERE ${conditions.join(" AND ")} ORDER BY d.updated_at DESC`,
      params
    );
    return rows.map((r) => mapDocAgg(r).document);
  }

  async getDocumentWithVersions(
    userId: string,
    documentId: string
  ): Promise<{ document: DocumentSummary; versions: DocumentVersion[] } | null> {
    const rows = await query<DocumentAggRow>(
      `${DOC_WITH_VERSIONS_SQL} WHERE d.id = $1 AND d.user_id = $2`,
      [documentId, userId]
    );
    return rows[0] ? mapDocAgg(rows[0]) : null;
  }

  async findByNormalizedTitle(userId: string, rawTitle: string): Promise<DocumentSummary | null> {
    const rows = await query<DocumentAggRow>(
      `${DOC_WITH_VERSIONS_SQL} WHERE d.user_id = $1 AND d.normalized_title = $2 ORDER BY d.updated_at DESC LIMIT 1`,
      [userId, normalizeTitle(rawTitle)]
    );
    return rows[0] ? mapDocAgg(rows[0]).document : null;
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
