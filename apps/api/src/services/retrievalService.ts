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
  }): Promise<RetrievedChunk[]> {
    const limit = params.limit ?? 8;
    const [queryVec] = await this.embeddings.embed([params.queryText], "query");
    const vecLiteral = `[${queryVec.join(",")}]`;

    const hasDocIds = Boolean(params.scope?.documentIds?.length);
    const hasDocTypes = Boolean(params.scope?.docTypes?.length);

    const rows = await query<HybridRow>(
      `
      WITH scoped_chunks AS (
        SELECT
          c.id AS chunk_id,
          c.document_id,
          c.version_id,
          v.version_number,
          d.title AS document_title,
          c.chunk_type,
          c.section_path,
          c.page_start,
          c.page_end,
          c.table_title,
          c.content,
          c.embedding,
          c.tsv
        FROM document_chunks c
        INNER JOIN document_versions v
          ON v.id = c.version_id AND v.is_active = true AND v.user_id = $1
        INNER JOIN documents d
          ON d.id = c.document_id AND d.user_id = $1
        WHERE c.user_id = $1
          AND c.is_active = true
          AND ($3::uuid[] IS NULL OR c.document_id = ANY($3::uuid[]))
          AND ($4::text[] IS NULL OR d.doc_type = ANY($4::text[]))
      ),
      vec_ranked AS (
        SELECT
          chunk_id,
          (1.0 - (embedding <=> $2::vector))::float8 AS similarity_score,
          ROW_NUMBER() OVER (ORDER BY embedding <=> $2::vector ASC) AS vec_rank
        FROM scoped_chunks
        ORDER BY embedding <=> $2::vector ASC
        LIMIT 25
      ),
      lex_ranked AS (
        SELECT
          chunk_id,
          ts_rank_cd(tsv, websearch_to_tsquery('english', $5))::float8 AS lexical_score,
          ROW_NUMBER() OVER (
            ORDER BY ts_rank_cd(tsv, websearch_to_tsquery('english', $5)) DESC
          ) AS lex_rank
        FROM scoped_chunks
        WHERE tsv @@ websearch_to_tsquery('english', $5)
        ORDER BY lexical_score DESC
        LIMIT 25
      ),
      combined AS (
        SELECT
          COALESCE(v.chunk_id, l.chunk_id) AS chunk_id,
          COALESCE(v.similarity_score, 0.0)::float8 AS similarity_score,
          COALESCE(l.lexical_score, 0.0)::float8 AS lexical_score,
          (
            COALESCE(1.0 / (60.0 + v.vec_rank), 0.0) +
            COALESCE(1.0 / (60.0 + l.lex_rank), 0.0)
          )::float8 AS rrf_score
        FROM vec_ranked v
        FULL OUTER JOIN lex_ranked l ON l.chunk_id = v.chunk_id
      )
      SELECT
        s.chunk_id,
        s.document_id,
        s.version_id,
        s.version_number,
        s.document_title,
        s.chunk_type,
        s.section_path,
        s.page_start,
        s.page_end,
        s.table_title,
        s.content,
        c.similarity_score,
        c.lexical_score,
        c.rrf_score
      FROM combined c
      INNER JOIN scoped_chunks s ON s.chunk_id = c.chunk_id
      ORDER BY c.rrf_score DESC, c.similarity_score DESC
      LIMIT $6
      `,
      [
        params.userId,
        vecLiteral,
        hasDocIds ? params.scope!.documentIds : null,
        hasDocTypes ? params.scope!.docTypes : null,
        params.queryText,
        limit,
      ]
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
