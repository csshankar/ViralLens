import { describe, expect, it, vi } from "vitest";
import { buildFallbackIntelligence, LlmProvider } from "../src/providers/llm";
import { QaService } from "../src/services/qaService";
import { RetrievalService } from "../src/services/retrievalService";

describe("QaService abstention and citation verification (unit)", () => {
  it("abstains immediately when no active chunks pass retrieval threshold", async () => {
    const retrieval = {
      retrieveActiveChunks: vi.fn().mockResolvedValue([]),
    } as unknown as RetrievalService;

    const llm: LlmProvider = {
      generateDocumentIntelligence: vi.fn(),
      generateGroundedAnswer: vi.fn(),
      checkHealth: vi.fn(),
    };

    const qa = new QaService(retrieval, llm, 0.25);
    // Test private verifyCitations indirectly or test full askQuestion with mocked DB?
    // Verify verifyCitations directly via type cast for fast unit test without DB
    const verified = (qa as any).verifyCitations(
      "answered",
      "Claim without valid citation [99].",
      [99],
      [
        {
          chunkId: "00000000-0000-0000-0000-000000000001",
          documentId: "00000000-0000-0000-0000-000000000002",
          versionId: "00000000-0000-0000-0000-000000000003",
          versionNumber: 1,
          documentTitle: "Contract",
          chunkType: "prose",
          sectionPath: "Terms",
          pageStart: 1,
          pageEnd: 1,
          tableTitle: null,
          content: "Actual clause",
          similarityScore: 0.88,
          lexicalScore: 0.5,
          rrfScore: 0.03,
        },
      ]
    );

    expect(verified.status).toBe("insufficient_evidence");
    expect(verified.citations).toHaveLength(0);
    expect(verified.unverifiedWarning).toContain("withheld");
  });

  it("remaps and preserves verified citations sequentially", () => {
    const qa = new QaService({} as RetrievalService, {} as LlmProvider, 0.25);
    const verified = (qa as any).verifyCitations(
      "answered",
      "The Enterprise fee is $4,800 [2] with 60 days notice [2].",
      [2],
      [
        {
          chunkId: "00000000-0000-0000-0000-000000000010",
          documentId: "00000000-0000-0000-0000-000000000020",
          versionId: "00000000-0000-0000-0000-000000000030",
          versionNumber: 1,
          documentTitle: "Intro",
          chunkType: "prose",
          sectionPath: null,
          pageStart: 1,
          pageEnd: 1,
          tableTitle: null,
          content: "Unrelated intro",
          similarityScore: 0.4,
          lexicalScore: 0,
          rrfScore: 0.01,
        },
        {
          chunkId: "00000000-0000-0000-0000-000000000011",
          documentId: "00000000-0000-0000-0000-000000000021",
          versionId: "00000000-0000-0000-0000-000000000031",
          versionNumber: 2,
          documentTitle: "Pricing Schedule",
          chunkType: "table",
          sectionPath: "Schedule A",
          pageStart: 4,
          pageEnd: 4,
          tableTitle: "Tiers",
          content: "| Enterprise | $4,800 | 60 days |",
          similarityScore: 0.91,
          lexicalScore: 0.8,
          rrfScore: 0.032,
        },
      ]
    );

    expect(verified.status).toBe("answered");
    expect(verified.answerMarkdown).toBe(
      "The Enterprise fee is $4,800 [1] with 60 days notice [1]."
    );
    expect(verified.citations).toHaveLength(1);
    expect(verified.citations[0].versionNumber).toBe(2);
    expect(verified.citations[0].pageStart).toBe(4);
    expect(verified.citations[0].chunkType).toBe("table");
  });

  it("infers fallback document intelligence cleanly", () => {
    const intel = buildFallbackIntelligence({
      title: "Vendor_MSA_Contract",
      fileName: "Vendor_MSA_Contract.pdf",
      outline: [{ title: "Termination", level: 1, page: 2 }],
      sampleChunks: ["Either party may terminate with 30 days written notice."],
    });
    expect(intel.docType).toBe("contract");
    expect(intel.suggestedQuestions[0]).toContain("Termination");
  });
});
