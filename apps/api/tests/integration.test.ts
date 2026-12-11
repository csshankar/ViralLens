import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { runMigrations } from "../src/db/migrate";
import { pool } from "../src/db/pool";
import { EmbeddingProvider } from "../src/providers/embedding";
import {
  buildFallbackIntelligence,
  LlmProvider,
} from "../src/providers/llm";
import { ParserClient } from "../src/services/parserClient";
import { StorageService } from "../src/services/storageService";

// Deterministic 768-dim embedding generator based on keyword buckets so semantic + lexical
// retrieval behave realistically in integration tests without requiring GPU/Ollama runtime.
class DeterministicTestEmbeddings implements EmbeddingProvider {
  readonly modelName = "test-embeddinggemma-2";
  readonly dimensions = 768;

  private vectorFor(text: string): number[] {
    const vec = new Array<number>(768).fill(0.001);
    const lower = text.toLowerCase();
    const keywords = [
      "notice",
      "termination",
      "30",
      "60",
      "days",
      "enterprise",
      "salary",
      "secret",
      "omega",
      "table",
      "sla",
      "refund",
    ];
    keywords.forEach((kw, idx) => {
      if (lower.includes(kw)) {
        for (let offset = 0; offset < 20; offset++) {
          vec[idx * 25 + offset] += 1.0;
        }
      }
    });
    const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
    return vec.map((v) => v / norm);
  }

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.vectorFor(t));
  }

  async checkHealth() {
    return { ok: true, detail: "Deterministic test embedder" };
  }
}

class DeterministicTestParser implements ParserClient {
  async parseFile(input: {
    filePath: string;
    mimeType: string;
    filename: string;
  }) {
    const raw = fs.readFileSync(input.filePath, "utf8");
    return {
      pageCount: 2,
      tableCount: raw.includes("|") ? 1 : 0,
      isScannedPdf: false,
      warning: null,
      outline: [{ title: "Terms", level: 1, page: 1 }],
      chunks: [
        {
          chunkIndex: 0,
          chunkType: raw.includes("|") ? ("table" as const) : ("prose" as const),
          sectionPath: "Terms",
          pageStart: 1,
          pageEnd: 1,
          tableTitle: raw.includes("|") ? "Policy Table" : null,
          content: raw,
          tokenCount: Math.max(1, Math.ceil(raw.length / 4)),
          metadata: {},
        },
      ],
    };
  }

  async checkHealth() {
    return { ok: true, detail: "Test parser" };
  }
}

class DeterministicTestLlm implements LlmProvider {
  async generateDocumentIntelligence(input: any) {
    return buildFallbackIntelligence(input);
  }

  async generateGroundedAnswer(input: {
    question: string;
    history: any[];
    sources: Array<{ sourceNumber: number; content: string }>;
  }) {
    const q = input.question.toLowerCase();
    if (q.includes("mars") || q.includes("quantum")) {
      return {
        status: "insufficient_evidence" as const,
        answerMarkdown: "This topic is not mentioned in your uploaded documents.",
        citedSourceNumbers: [],
      };
    }
    const first = input.sources[0];
    return {
      status: "answered" as const,
      answerMarkdown: `Based on the document: ${first.content.trim()} [1]`,
      citedSourceNumbers: [1],
    };
  }

  async checkHealth() {
    return { ok: true, detail: "Test LLM" };
  }
}

const describeDb = process.env.RUN_DB_TESTS === "true" ? describe : describe.skip;

describeDb("ViralLens End-to-End Guarantees (PostgreSQL + pgvector)", () => {
  let tmpStorage: string;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    await runMigrations();
    tmpStorage = fs.mkdtempSync(path.join(os.tmpdir(), "virallens-test-"));
    app = createApp({
      parser: new DeterministicTestParser(),
      embeddings: new DeterministicTestEmbeddings(),
      llm: new DeterministicTestLlm(),
      storage: new StorageService(tmpStorage),
    });
  });

  afterAll(async () => {
    fs.rmSync(tmpStorage, { recursive: true, force: true });
    await pool.end();
  });

  it("enforces privacy isolation, atomic versioning, abstention, and hard delete", async () => {
    const aliceAgent = request.agent(app);
    const bobAgent = request.agent(app);

    const aliceEmail = `alice_${Date.now()}@test.local`;
    const bobEmail = `bob_${Date.now()}@test.local`;

    await aliceAgent
      .post("/api/auth/register")
      .send({ email: aliceEmail, password: "Password123!", name: "Alice" })
      .expect(201);

    await bobAgent
      .post("/api/auth/register")
      .send({ email: bobEmail, password: "Password123!", name: "Bob" })
      .expect(201);

    // 1. Alice uploads v1 with notice period = 30 days and secret token OMEGA-991
    const v1Content =
      "| Tier | Notice Period | Secret |\n| --- | --- | --- |\n| Enterprise | 30 days | OMEGA-991 |";
    const uploadV1 = await aliceAgent
      .post("/api/documents/upload")
      .field("title", "Enterprise Policy")
      .attach("file", Buffer.from(v1Content, "utf8"), {
        filename: "policy.txt",
        contentType: "text/plain",
      })
      .expect(201);

    const docId = uploadV1.body.document.id as string;
    expect(uploadV1.body.document.activeVersion.versionNumber).toBe(1);

    // 2. Bob cannot see, download, delete, or query Alice's document
    const bobList = await bobAgent.get("/api/documents").expect(200);
    expect(bobList.body.documents).toHaveLength(0);

    await bobAgent.get(`/api/documents/${docId}`).expect(404);
    await bobAgent.delete(`/api/documents/${docId}`).expect(404);

    const bobAsk = await bobAgent
      .post("/api/chat/ask")
      .send({ question: "What is the Enterprise notice period and OMEGA-991?" })
      .expect(200);
    expect(bobAsk.body.assistantMessage.status).toBe("insufficient_evidence");
    expect(bobAsk.body.assistantMessage.citations).toHaveLength(0);

    // 3. Alice asks about v1 -> gets 30 days cited from v1
    const aliceAskV1 = await aliceAgent
      .post("/api/chat/ask")
      .send({ question: "What is the Enterprise notice period?" })
      .expect(200);
    expect(aliceAskV1.body.assistantMessage.status).toBe("answered");
    expect(aliceAskV1.body.assistantMessage.content).toContain("30 days");
    expect(aliceAskV1.body.assistantMessage.citations[0].versionNumber).toBe(1);
    const convId = aliceAskV1.body.conversation.id as string;

    // 4. Alice uploads v2 updating notice period to 60 days
    const v2Content =
      "| Tier | Notice Period | Secret |\n| --- | --- | --- |\n| Enterprise | 60 days | OMEGA-991 |";
    const uploadV2 = await aliceAgent
      .post(`/api/documents/${docId}/versions`)
      .attach("file", Buffer.from(v2Content, "utf8"), {
        filename: "policy_v2.txt",
        contentType: "text/plain",
      })
      .expect(201);

    expect(uploadV2.body.document.activeVersion.versionNumber).toBe(2);

    // Verify v1 is superseded and never returned
    const detailAfterV2 = await aliceAgent.get(`/api/documents/${docId}`).expect(200);
    const v1Row = detailAfterV2.body.versions.find((v: any) => v.versionNumber === 1);
    const v2Row = detailAfterV2.body.versions.find((v: any) => v.versionNumber === 2);
    expect(v1Row.isActive).toBe(false);
    expect(v1Row.status).toBe("superseded");
    expect(v2Row.isActive).toBe(true);

    const aliceAskV2 = await aliceAgent
      .post("/api/chat/ask")
      .send({
        conversationId: convId,
        question: "What is the Enterprise notice period?",
      })
      .expect(200);
    expect(aliceAskV2.body.assistantMessage.content).toContain("60 days");
    expect(aliceAskV2.body.assistantMessage.content).not.toContain("30 days");
    expect(aliceAskV2.body.assistantMessage.citations[0].versionNumber).toBe(2);

    // 5. Out-of-scope question abstains
    const abstained = await aliceAgent
      .post("/api/chat/ask")
      .send({ question: "What is the quantum mars colonization budget?" })
      .expect(200);
    expect(abstained.body.assistantMessage.status).toBe("insufficient_evidence");
    expect(abstained.body.assistantMessage.citations).toHaveLength(0);

    // 6. Hard delete removes DB rows, files on disk, and scrubs old chat citations
    const delRes = await aliceAgent.delete(`/api/documents/${docId}`).expect(200);
    expect(delRes.body.deleted).toBe(true);
    expect(delRes.body.purgedVersions).toBe(2);
    expect(delRes.body.purgedChunks).toBe(2);
    expect(delRes.body.purgedFiles).toBe(2);
    expect(delRes.body.scrubbedMessages).toBeGreaterThanOrEqual(2);

    // Disk directory is completely gone
    const remainingUserFiles = fs.readdirSync(tmpStorage, { recursive: true });
    expect(
      remainingUserFiles.some((p) => String(p).includes(docId))
    ).toBe(false);

    // Past conversation citation excerpts are scrubbed
    const msgsAfterDel = await aliceAgent
      .get(`/api/chat/conversations/${convId}/messages`)
      .expect(200);
    const citedMsgs = msgsAfterDel.body.messages.filter(
      (m: any) => m.role === "assistant" && m.citations.length > 0
    );
    for (const m of citedMsgs) {
      for (const c of m.citations) {
        expect(c.deleted).toBe(true);
        expect(c.excerpt).toBe("[Source permanently deleted by user]");
        expect(c.excerpt).not.toContain("OMEGA-991");
      }
    }

    // Subsequent ask finds nothing
    const askAfterDelete = await aliceAgent
      .post("/api/chat/ask")
      .send({ question: "What is the Enterprise notice period?" })
      .expect(200);
    expect(askAfterDelete.body.assistantMessage.status).toBe("insufficient_evidence");
  });
});
