import crypto from "node:crypto";
import {
  AnswerStatus,
  AskQuestionRequest,
  ChatMessage,
  Citation,
  ConversationSummary,
} from "@virallens/shared";
import { env } from "../config/env";
import { query, withTransaction } from "../db/pool";
import { LlmProvider, RetrievedSourceForLlm } from "../providers/llm";
import { RetrievedChunk, RetrievalService } from "./retrievalService";

interface ConversationRow {
  id: string;
  title: string;
  created_at: Date;
  updated_at: Date;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  role: "user" | "assistant";
  content: string;
  status: AnswerStatus | null;
  citations: Citation[];
  unverified_warning: string | null;
  created_at: Date;
}

const mapConversation = (r: ConversationRow): ConversationSummary => ({
  id: r.id,
  title: r.title,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

const mapMessage = (row: MessageRow): ChatMessage => ({
  id: row.id,
  conversationId: row.conversation_id,
  role: row.role,
  content: row.content,
  status: row.status,
  citations: Array.isArray(row.citations) ? row.citations : [],
  unverifiedWarning: row.unverified_warning,
  createdAt: row.created_at.toISOString(),
});

export class QaService {
  constructor(
    private readonly retrieval: RetrievalService,
    private readonly llm: LlmProvider,
    private readonly minRetrievalScore = env.MIN_RETRIEVAL_SCORE
  ) {}

  async listConversations(userId: string): Promise<ConversationSummary[]> {
    const rows = await query<ConversationRow>(
      `SELECT id, title, created_at, updated_at FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC`,
      [userId]
    );
    return rows.map(mapConversation);
  }

  async getConversationMessages(userId: string, conversationId: string): Promise<ChatMessage[] | null> {
    const convs = await query<{ id: string }>(
      `SELECT id FROM conversations WHERE id = $1 AND user_id = $2`,
      [conversationId, userId]
    );
    if (convs.length === 0) return null;

    const msgs = await query<MessageRow>(
      `SELECT id, conversation_id, role, content, status, citations, unverified_warning, created_at
       FROM messages WHERE conversation_id = $1 AND user_id = $2 ORDER BY created_at ASC`,
      [conversationId, userId]
    );
    return msgs.map(mapMessage);
  }

  async deleteConversation(userId: string, conversationId: string): Promise<boolean> {
    const rows = await query<{ id: string }>(
      `DELETE FROM conversations WHERE id = $1 AND user_id = $2 RETURNING id`,
      [conversationId, userId]
    );
    return rows.length > 0;
  }

  async askQuestion(
    userId: string,
    input: AskQuestionRequest,
    geminiApiKey?: string
  ): Promise<{ conversation: ConversationSummary; userMessage: ChatMessage; assistantMessage: ChatMessage }> {
    const loadHistory = async (): Promise<{ title: string; history: MessageRow[] }> => {
      if (!input.conversationId) {
        return { title: input.question.slice(0, 72), history: [] };
      }
      const rows = await query<{
        title: string;
        msg_id: string | null;
        role: "user" | "assistant" | null;
        content: string | null;
        created_at: Date | null;
      }>(
        `SELECT c.title, m.id AS msg_id, m.role, m.content, m.created_at
         FROM conversations c
         LEFT JOIN LATERAL (
           SELECT id, role, content, created_at
           FROM messages
           WHERE conversation_id = c.id AND user_id = $2
           ORDER BY created_at DESC
           LIMIT 6
         ) m ON true
         WHERE c.id = $1 AND c.user_id = $2
         ORDER BY m.created_at ASC`,
        [input.conversationId, userId]
      );
      if (rows.length === 0) {
        throw Object.assign(new Error("Conversation not found"), { statusCode: 404 });
      }
      const history: MessageRow[] = rows
        .filter((r) => r.msg_id !== null && r.role !== null && r.content !== null)
        .map((r) => ({
          id: r.msg_id!,
          conversation_id: input.conversationId!,
          role: r.role!,
          content: r.content!,
          status: null,
          citations: [],
          unverified_warning: null,
          created_at: r.created_at!,
        }));
      return { title: rows[0].title, history };
    };

    const [{ title: convTitle, history: historyRows }, retrieved] = await Promise.all([
      loadHistory(),
      this.retrieval.retrieveActiveChunks({
        userId,
        queryText: input.question,
        scope: input.scope,
        limit: 8,
        geminiApiKey,
      }),
    ]);

    const maxSim = retrieved.reduce((acc, item) => Math.max(acc, item.similarityScore), 0);
    const hasLexicalHit = retrieved.some((item) => item.lexicalScore > 0);

    let status: AnswerStatus = "insufficient_evidence";
    let answerMarkdown = "";
    let citations: Citation[] = [];
    let unverifiedWarning: string | null = null;

    if (retrieved.length === 0 || (maxSim < this.minRetrievalScore && !hasLexicalHit)) {
      if (retrieved.length === 0) {
        const failedRes = await query<{
          error_message: string | null;
          ready_count: string;
        }>(
          `SELECT
             (SELECT dv.error_message
              FROM document_versions dv
              JOIN documents d ON d.id = dv.document_id
              WHERE d.user_id = $1 AND dv.status = 'failed'
              ORDER BY dv.created_at DESC
              LIMIT 1) AS error_message,
             (SELECT COUNT(*)::text
              FROM document_versions dv
              JOIN documents d ON d.id = dv.document_id
              WHERE d.user_id = $1 AND dv.is_active = TRUE AND dv.status = 'ready') AS ready_count`,
          [userId]
        );
        const row = failedRes[0];
        const readyCount = Number(row?.ready_count || 0);
        if (readyCount === 0 && row?.error_message) {
          answerMarkdown = `No indexed document content is available yet because your latest upload failed (${row.error_message}). Check the error shown on the document card or open Settings to verify AI & service status.`;
        } else {
          answerMarkdown =
            "I could not find any active document content matching your scope. Please upload a document or broaden your document filter.";
        }
      } else {
        answerMarkdown =
          "I could not find sufficiently relevant evidence in your active documents to answer this reliably, so I did not guess.";
      }
    } else {
      const llmSources: RetrievedSourceForLlm[] = retrieved.map((r, idx) => ({
        sourceNumber: idx + 1,
        documentTitle: r.documentTitle,
        versionNumber: r.versionNumber,
        pageStart: r.pageStart,
        pageEnd: r.pageEnd,
        sectionPath: r.sectionPath,
        chunkType: r.chunkType,
        tableTitle: r.tableTitle,
        content: r.content,
      }));
      const raw = await this.llm.generateGroundedAnswer(
        {
          question: input.question,
          history: historyRows.map((m) => ({ role: m.role, content: m.content })),
          sources: llmSources,
        },
        geminiApiKey
      );
      ({ status, answerMarkdown, citations, unverifiedWarning } = this.verifyCitations(
        raw.status,
        raw.answerMarkdown,
        raw.citedSourceNumbers,
        retrieved
      ));
    }

    return withTransaction(async (client) => {
      const convRes = input.conversationId
        ? await client.query<ConversationRow>(
            `UPDATE conversations SET updated_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING id, title, created_at, updated_at`,
            [input.conversationId, userId]
          )
        : await client.query<ConversationRow>(
            `INSERT INTO conversations (id, user_id, title) VALUES ($1, $2, $3) RETURNING id, title, created_at, updated_at`,
            [crypto.randomUUID(), userId, convTitle]
          );
      const conv = convRes.rows[0];

      const uRes = await client.query<MessageRow>(
        `INSERT INTO messages (id, conversation_id, user_id, role, content, status, citations)
         VALUES ($1, $2, $3, 'user', $4, NULL, '[]'::jsonb) RETURNING *`,
        [crypto.randomUUID(), conv.id, userId, input.question]
      );
      const aRes = await client.query<MessageRow>(
        `INSERT INTO messages (id, conversation_id, user_id, role, content, status, citations, unverified_warning)
         VALUES ($1, $2, $3, 'assistant', $4, $5, $6::jsonb, $7) RETURNING *`,
        [crypto.randomUUID(), conv.id, userId, answerMarkdown, status, JSON.stringify(citations), unverifiedWarning]
      );

      return {
        conversation: mapConversation(conv),
        userMessage: mapMessage(uRes.rows[0]),
        assistantMessage: mapMessage(aRes.rows[0]),
      };
    });
  }

  private verifyCitations(
    rawStatus: AnswerStatus,
    rawMarkdown: string,
    citedSourceNumbers: number[],
    retrieved: RetrievedChunk[]
  ): { status: AnswerStatus; answerMarkdown: string; citations: Citation[]; unverifiedWarning: string | null } {
    const inlineNums = Array.from(rawMarkdown.matchAll(/\[(\d+)\]/g), (m) => Number(m[1])).filter(
      (n) => Number.isInteger(n) && n > 0
    );
    const requestedNums = Array.from(new Set([...citedSourceNumbers, ...inlineNums]));
    const validNums = requestedNums.filter((n) => n >= 1 && n <= retrieved.length).sort((a, b) => a - b);
    const invalidCount = requestedNums.length - validNums.length;

    const remap = new Map<number, number>();
    const citations: Citation[] = validNums.map((origNum, idx) => {
      const newNum = idx + 1;
      remap.set(origNum, newNum);
      const chunk = retrieved[origNum - 1];
      return {
        index: newNum,
        chunkId: chunk.chunkId,
        documentId: chunk.documentId,
        versionId: chunk.versionId,
        versionNumber: chunk.versionNumber,
        documentTitle: chunk.documentTitle,
        pageStart: chunk.pageStart,
        pageEnd: chunk.pageEnd,
        sectionPath: chunk.sectionPath,
        chunkType: chunk.chunkType,
        tableTitle: chunk.tableTitle,
        excerpt: chunk.content,
        similarityScore: Number(chunk.similarityScore.toFixed(4)),
      };
    });

    if (rawStatus !== "insufficient_evidence" && citations.length === 0) {
      return {
        status: "insufficient_evidence",
        answerMarkdown:
          "I could not verify supporting citations in your active documents for a reliable answer, so I did not provide an ungrounded claim.",
        citations: [],
        unverifiedWarning: "Model response lacked verifiable citations and was withheld.",
      };
    }

    const sanitizedMarkdown = rawMarkdown
      .replace(/\s*\[(\d+)\]/g, (full, numStr) => {
        const mapped = remap.get(Number(numStr));
        if (!mapped) return "";
        return full.startsWith(" ") ? ` [${mapped}]` : `[${mapped}]`;
      })
      .replace(/ +([.,;:!?])/g, "$1")
      .trim();

    return {
      status: rawStatus,
      answerMarkdown: sanitizedMarkdown,
      citations,
      unverifiedWarning:
        invalidCount > 0 ? `Removed ${invalidCount} unverified citation reference(s).` : null,
    };
  }
}
