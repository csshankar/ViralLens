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
  user_id: string;
  title: string;
  created_at: Date;
  updated_at: Date;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  user_id: string;
  role: "user" | "assistant";
  content: string;
  status: AnswerStatus | null;
  citations: Citation[];
  unverified_warning: string | null;
  created_at: Date;
}

function mapMessage(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content,
    status: row.status,
    citations: Array.isArray(row.citations) ? row.citations : [],
    unverifiedWarning: row.unverified_warning,
    createdAt: row.created_at.toISOString(),
  };
}

function extractInlineCitationNumbers(markdown: string): number[] {
  const nums = new Set<number>();
  const matches = markdown.matchAll(/\[(\d+)\]/g);
  for (const m of matches) {
    const val = Number(m[1]);
    if (Number.isInteger(val) && val > 0) {
      nums.add(val);
    }
  }
  return Array.from(nums);
}

export class QaService {
  constructor(
    private readonly retrieval: RetrievalService,
    private readonly llm: LlmProvider,
    private readonly minRetrievalScore = env.MIN_RETRIEVAL_SCORE
  ) {}

  async listConversations(userId: string): Promise<ConversationSummary[]> {
    const rows = await query<ConversationRow>(
      `SELECT * FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC`,
      [userId]
    );
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    }));
  }

  async getConversationMessages(
    userId: string,
    conversationId: string
  ): Promise<ChatMessage[] | null> {
    const convs = await query<ConversationRow>(
      `SELECT * FROM conversations WHERE id = $1 AND user_id = $2`,
      [conversationId, userId]
    );
    if (convs.length === 0) return null;

    const msgs = await query<MessageRow>(
      `SELECT * FROM messages WHERE conversation_id = $1 AND user_id = $2 ORDER BY created_at ASC`,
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
    input: AskQuestionRequest
  ): Promise<{ conversation: ConversationSummary; userMessage: ChatMessage; assistantMessage: ChatMessage }> {
    let conversationId = input.conversationId;
    let convTitle = input.question.slice(0, 72);

    if (conversationId) {
      const existing = await query<ConversationRow>(
        `SELECT * FROM conversations WHERE id = $1 AND user_id = $2`,
        [conversationId, userId]
      );
      if (existing.length === 0) {
        throw Object.assign(new Error("Conversation not found"), { statusCode: 404 });
      }
      convTitle = existing[0].title;
    }

    const historyRows = conversationId
      ? await query<MessageRow>(
          `SELECT * FROM messages WHERE conversation_id = $1 AND user_id = $2 ORDER BY created_at ASC`,
          [conversationId, userId]
        )
      : [];

    const retrieved = await this.retrieval.retrieveActiveChunks({
      userId,
      queryText: input.question,
      scope: input.scope,
      limit: 8,
    });

    const maxSim = retrieved.reduce(
      (acc, item) => Math.max(acc, item.similarityScore),
      0
    );
    const hasLexicalHit = retrieved.some((item) => item.lexicalScore > 0);

    let status: AnswerStatus = "insufficient_evidence";
    let answerMarkdown = "";
    let citations: Citation[] = [];
    let unverifiedWarning: string | null = null;

    // Pre-LLM abstention gate: refuse to guess if no active document evidence matches
    if (retrieved.length === 0 || (maxSim < this.minRetrievalScore && !hasLexicalHit)) {
      status = "insufficient_evidence";
      answerMarkdown =
        retrieved.length === 0
          ? "I could not find any active document content matching your scope. Please upload a document or broaden your document filter."
          : "I could not find sufficiently relevant evidence in your active documents to answer this reliably, so I did not guess.";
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

      const raw = await this.llm.generateGroundedAnswer({
        question: input.question,
        history: historyRows.map((m) => ({ role: m.role, content: m.content })),
        sources: llmSources,
      });

      const verified = this.verifyCitations(raw.status, raw.answerMarkdown, raw.citedSourceNumbers, retrieved);
      status = verified.status;
      answerMarkdown = verified.answerMarkdown;
      citations = verified.citations;
      unverifiedWarning = verified.unverifiedWarning;
    }

    const saved = await withTransaction(async (client) => {
      if (!conversationId) {
        conversationId = crypto.randomUUID();
        await client.query(
          `INSERT INTO conversations (id, user_id, title) VALUES ($1, $2, $3)`,
          [conversationId, userId, convTitle]
        );
      } else {
        await client.query(
          `UPDATE conversations SET updated_at = NOW() WHERE id = $1 AND user_id = $2`,
          [conversationId, userId]
        );
      }

      const userMsgId = crypto.randomUUID();
      const assistantMsgId = crypto.randomUUID();

      const uRes = await client.query<MessageRow>(
        `INSERT INTO messages (id, conversation_id, user_id, role, content, status, citations)
         VALUES ($1, $2, $3, 'user', $4, NULL, '[]'::jsonb)
         RETURNING *`,
        [userMsgId, conversationId, userId, input.question]
      );

      const aRes = await client.query<MessageRow>(
        `INSERT INTO messages (id, conversation_id, user_id, role, content, status, citations, unverified_warning)
         VALUES ($1, $2, $3, 'assistant', $4, $5, $6::jsonb, $7)
         RETURNING *`,
        [
          assistantMsgId,
          conversationId,
          userId,
          answerMarkdown,
          status,
          JSON.stringify(citations),
          unverifiedWarning,
        ]
      );

      const cRes = await client.query<ConversationRow>(
        `SELECT * FROM conversations WHERE id = $1 AND user_id = $2`,
        [conversationId, userId]
      );

      return {
        conversation: {
          id: cRes.rows[0].id,
          title: cRes.rows[0].title,
          createdAt: cRes.rows[0].created_at.toISOString(),
          updatedAt: cRes.rows[0].updated_at.toISOString(),
        },
        userMessage: mapMessage(uRes.rows[0]),
        assistantMessage: mapMessage(aRes.rows[0]),
      };
    });

    return saved;
  }

  private verifyCitations(
    rawStatus: AnswerStatus,
    rawMarkdown: string,
    citedSourceNumbers: number[],
    retrieved: RetrievedChunk[]
  ): {
    status: AnswerStatus;
    answerMarkdown: string;
    citations: Citation[];
    unverifiedWarning: string | null;
  } {
    const inlineNums = extractInlineCitationNumbers(rawMarkdown);
    const requestedNums = Array.from(new Set([...citedSourceNumbers, ...inlineNums]));

    const validNums: number[] = [];
    const invalidNums: number[] = [];

    for (const n of requestedNums) {
      if (n >= 1 && n <= retrieved.length) {
        validNums.push(n);
      } else {
        invalidNums.push(n);
      }
    }

    // Re-number valid citations sequentially [1..k] and rewrite markers in markdown
    const remap = new Map<number, number>();
    const citations: Citation[] = [];

    validNums.sort((a, b) => a - b).forEach((origNum, idx) => {
      const newNum = idx + 1;
      remap.set(origNum, newNum);
      const chunk = retrieved[origNum - 1];
      citations.push({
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
      });
    });

    let sanitizedMarkdown = rawMarkdown.replace(/\[(\d+)\]/g, (_, numStr) => {
      const n = Number(numStr);
      const mapped = remap.get(n);
      return mapped ? `[${mapped}]` : "";
    });

    let unverifiedWarning: string | null = null;
    if (invalidNums.length > 0) {
      unverifiedWarning = `Removed ${invalidNums.length} unverified citation reference(s).`;
    }

    // Never allow a claimed answer without at least one verified active citation
    if (rawStatus !== "insufficient_evidence" && citations.length === 0) {
      return {
        status: "insufficient_evidence",
        answerMarkdown:
          "I could not verify supporting citations in your active documents for a reliable answer, so I did not provide an ungrounded claim.",
        citations: [],
        unverifiedWarning:
          "Model response lacked verifiable citations and was withheld.",
      };
    }

    return {
      status: rawStatus,
      answerMarkdown: sanitizedMarkdown.trim(),
      citations,
      unverifiedWarning,
    };
  }
}
