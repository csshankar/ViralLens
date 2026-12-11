import { AskScope, ChunkType } from "@virallens/shared";
import { query } from "../db/pool";
import { EmbeddingProvider } from "../providers/embedding";

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  documentTitle: string;
  chunkType: ChunkType;
  sectionPath: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  tableTitle: string | null;
  content: string;
  similarityScore: number;
  lexicalScore: number;
  rrfScore: number;
}

interface HybridRow {
  chunk_id: string;
  document_id: string;
  version_id: string;
  version_number: number;
  document_title: string;
  chunk_type: ChunkType;
  section_path: string | null;
  page_start: number | null;
  page_end: number | null;
  table_title: string | null;
  content: string;
  similarity_score: number;
  lexical_score: number;
  rrf_score: number;
}

export class RetrievalService {
  constructor(private readonly embeddings: EmbeddingProvider) {}

  async retrieveActiveChunks(params: {
    userId: string;
    queryText: string;
    scope?: AskScope;
    limit?: number;
    geminiApiKey?: string;
  }): Promise<RetrievedChunk[]> {
    const limit = params.limit ?? 8;
    const [queryVec] = await this.embeddings.embed([params.queryText], "query", params.geminiApiKey);
    const vecLiteral = `[${queryVec.join(",")}]`;
    const docIds = params.scope?.documentIds?.length ? params.scope.documentIds : null;
    const docTypes = params.scope?.docTypes?.length ? params.scope.docTypes : null;

    // Push user_id + is_active directly onto document_chunks inside vec_ranked and lex_ranked
    // so PostgreSQL can use partial HNSW (idx_chunks_active_vec) and GIN (idx_chunks_active_tsv) indexes.
    const rows = await query<HybridRow>(
      `
      WITH vec_ranked AS (
        SELECT
          c.id AS chunk_id,
          (1.0 - (c.embedding <=> $2::vector))::float8 AS similarity_score,
          ROW_NUMBER() OVER (ORDER BY c.embedding <=> $2::vector ASC) AS vec_rank
        FROM document_chunks c
        WHERE c.user_id = $1
          AND c.is_active = true
          AND ($3::uuid[] IS NULL OR c.document_id = ANY($3::uuid[]))
          AND ($4::text[] IS NULL OR EXISTS (
            SELECT 1 FROM documents d
            WHERE d.id = c.document_id AND d.user_id = $1 AND d.doc_type = ANY($4::text[])
          ))
        ORDER BY c.embedding <=> $2::vector ASC
        LIMIT 25
      ),
      lex_ranked AS (
        SELECT
          c.id AS chunk_id,
          ts_rank_cd(c.tsv, websearch_to_tsquery('english', $5))::float8 AS lexical_score,
          ROW_NUMBER() OVER (
            ORDER BY ts_rank_cd(c.tsv, websearch_to_tsquery('english', $5)) DESC
          ) AS lex_rank
        FROM document_chunks c
        WHERE c.user_id = $1
          AND c.is_active = true
          AND c.tsv @@ websearch_to_tsquery('english', $5)
          AND ($3::uuid[] IS NULL OR c.document_id = ANY($3::uuid[]))
          AND ($4::text[] IS NULL OR EXISTS (
            SELECT 1 FROM documents d
            WHERE d.id = c.document_id AND d.user_id = $1 AND d.doc_type = ANY($4::text[])
          ))
        ORDER BY lexical_score DESC
        LIMIT 25
      ),
      combined AS (
        SELECT
          COALESCE(v.chunk_id, l.chunk_id) AS chunk_id,
          COALESCE(v.similarity_score, 0.0)::float8 AS similarity_score,
          COALESCE(l.lexical_score, 0.0)::float8 AS lexical_score,
          (COALESCE(1.0 / (60.0 + v.vec_rank), 0.0) + COALESCE(1.0 / (60.0 + l.lex_rank), 0.0))::float8 AS rrf_score
        FROM vec_ranked v
        FULL OUTER JOIN lex_ranked l ON l.chunk_id = v.chunk_id
      )
      SELECT
        c.id AS chunk_id, c.document_id, c.version_id, v.version_number,
        d.title AS document_title, c.chunk_type, c.section_path, c.page_start,
        c.page_end, c.table_title, c.content,
        cmb.similarity_score, cmb.lexical_score, cmb.rrf_score
      FROM combined cmb
      INNER JOIN document_chunks c ON c.id = cmb.chunk_id AND c.user_id = $1 AND c.is_active = true
      INNER JOIN document_versions v ON v.id = c.version_id AND v.is_active = true AND v.user_id = $1
      INNER JOIN documents d ON d.id = c.document_id AND d.user_id = $1
      ORDER BY cmb.rrf_score DESC, cmb.similarity_score DESC
      LIMIT $6
      `,
      [params.userId, vecLiteral, docIds, docTypes, params.queryText, limit]
    );

    return rows.map((r) => ({
      chunkId: r.chunk_id,
      documentId: r.document_id,
      versionId: r.version_id,
      versionNumber: r.version_number,
      documentTitle: r.document_title,
      chunkType: r.chunk_type,
      sectionPath: r.section_path,
      pageStart: r.page_start,
      pageEnd: r.page_end,
      tableTitle: r.table_title,
      content: r.content,
      similarityScore: Number(r.similarity_score),
      lexicalScore: Number(r.lexical_score),
      rrfScore: Number(r.rrf_score),
    }));
  }
}
