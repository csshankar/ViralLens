import { GoogleGenAI, Type } from "@google/genai";
import {
  AnswerStatus,
  DocType,
  DocTypeSchema,
  OutlineItem,
} from "@virallens/shared";
import { env } from "../config/env";

export interface GeneratedIntelligence {
  docType: DocType;
  summary: string;
  keyTopics: string[];
  suggestedQuestions: string[];
}

export interface RetrievedSourceForLlm {
  sourceNumber: number;
  documentTitle: string;
  versionNumber: number;
  pageStart: number | null;
  pageEnd: number | null;
  sectionPath: string | null;
  chunkType: "prose" | "table" | "list";
  tableTitle: string | null;
  content: string;
}

export interface RawGroundedAnswer {
  status: AnswerStatus;
  answerMarkdown: string;
  citedSourceNumbers: number[];
}

export interface LlmProvider {
  generateDocumentIntelligence(input: {
    title: string;
    fileName: string;
    outline: OutlineItem[];
    sampleChunks: string[];
  }): Promise<GeneratedIntelligence>;

  generateGroundedAnswer(input: {
    question: string;
    history: Array<{ role: "user" | "assistant"; content: string }>;
    sources: RetrievedSourceForLlm[];
  }): Promise<RawGroundedAnswer>;

  checkHealth(): Promise<{ ok: boolean; detail: string }>;
}

const INTELLIGENCE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    docType: {
      type: Type.STRING,
      enum: ["contract", "policy", "manual", "report", "spreadsheet", "other"],
    },
    summary: { type: Type.STRING },
    keyTopics: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    suggestedQuestions: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
  },
  required: ["docType", "summary", "keyTopics", "suggestedQuestions"],
};

const ANSWER_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    status: {
      type: Type.STRING,
      enum: ["answered", "partial", "insufficient_evidence"],
    },
    answerMarkdown: { type: Type.STRING },
    citedSourceNumbers: {
      type: Type.ARRAY,
      items: { type: Type.INTEGER },
    },
  },
  required: ["status", "answerMarkdown", "citedSourceNumbers"],
};

function buildSourceBlock(s: RetrievedSourceForLlm): string {
  const pageInfo = s.pageStart
    ? s.pageEnd && s.pageEnd !== s.pageStart
      ? `Pages ${s.pageStart}-${s.pageEnd}`
      : `Page ${s.pageStart}`
    : "Page N/A";
  const section = s.sectionPath ? ` | Section: ${s.sectionPath}` : "";
  const table = s.tableTitle ? ` | Table: ${s.tableTitle}` : "";
  return `=== SOURCE [${s.sourceNumber}] (${s.documentTitle} v${s.versionNumber} | ${pageInfo}${section}${table} | Type: ${s.chunkType}) ===\n${s.content}`;
}

export function buildFallbackIntelligence(input: {
  title: string;
  fileName: string;
  outline: OutlineItem[];
  sampleChunks: string[];
}): GeneratedIntelligence {
  const lower = `${input.title} ${input.fileName}`.toLowerCase();
  let docType: DocType = "other";
  if (lower.includes("contract") || lower.includes("agreement") || lower.includes("msa")) {
    docType = "contract";
  } else if (lower.includes("policy") || lower.includes("handbook")) {
    docType = "policy";
  } else if (lower.includes("manual") || lower.includes("guide")) {
    docType = "manual";
  } else if (lower.includes("report") || lower.includes("audit")) {
    docType = "report";
  } else if (lower.endsWith(".csv") || lower.endsWith(".xlsx")) {
    docType = "spreadsheet";
  }

  const headings = input.outline.slice(0, 5).map((o) => o.title);
  const firstSnippet = (input.sampleChunks[0] || "").slice(0, 260).trim();
  const summary =
    headings.length > 0
      ? `Covers ${headings.join(", ")}. ${firstSnippet ? firstSnippet + "..." : ""}`
      : firstSnippet
      ? `${firstSnippet}...`
      : `Uploaded document "${input.title}".`;

  const suggestedQuestions =
    headings.length > 0
      ? headings.slice(0, 3).map((h) => `What does this document specify about ${h}?`)
      : [`What are the main points covered in ${input.title}?`];

  return {
    docType,
    summary,
    keyTopics: headings.slice(0, 5),
    suggestedQuestions,
  };
}

export class GeminiLlmProvider implements LlmProvider {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly client: GoogleGenAI | null;

  constructor(apiKey = env.GEMINI_API_KEY, model = env.GEMINI_MODEL) {
    this.apiKey = apiKey;
    this.model = model;
    this.client = apiKey ? new GoogleGenAI({ apiKey }) : null;
  }

  async generateDocumentIntelligence(input: {
    title: string;
    fileName: string;
    outline: OutlineItem[];
    sampleChunks: string[];
  }): Promise<GeneratedIntelligence> {
    if (!this.client) {
      return buildFallbackIntelligence(input);
    }

    const outlineText =
      input.outline.length > 0
        ? input.outline
            .slice(0, 25)
            .map((o) => `- ${"  ".repeat(o.level - 1)}${o.title} (p.${o.page ?? "?"})`)
            .join("\n")
        : "(No headings detected)";

    const excerpts = input.sampleChunks
      .slice(0, 8)
      .map((c, idx) => `--- Excerpt ${idx + 1} ---\n${c.slice(0, 1200)}`)
      .join("\n\n");

    const prompt = [
      `Analyze the uploaded document "${input.title}" (file: ${input.fileName}) strictly from the outline and excerpts below.`,
      `Produce:`,
      `1. docType: one of contract, policy, manual, report, spreadsheet, other`,
      `2. summary: a concise, factual 3-4 sentence overview so someone unfamiliar with the file immediately knows what it contains`,
      `3. keyTopics: 4 to 7 short topic tags or key entities found in the excerpts`,
      `4. suggestedQuestions: 3 concrete, practical questions a reader could ask that appear answerable from this document`,
      ``,
      `OUTLINE:\n${outlineText}`,
      ``,
      `EXCERPTS:\n${excerpts}`,
    ].join("\n");

    try {
      const response = await this.client.models.generateContent({
        model: this.model,
        contents: prompt,
        config: {
          temperature: 0.1,
          responseMimeType: "application/json",
          responseSchema: INTELLIGENCE_RESPONSE_SCHEMA,
        },
      });

      const parsed = JSON.parse(response.text || "{}") as Partial<GeneratedIntelligence>;
      const validType = DocTypeSchema.safeParse(parsed.docType);
      return {
        docType: validType.success ? validType.data : "other",
        summary:
          typeof parsed.summary === "string" && parsed.summary.trim()
            ? parsed.summary.trim()
            : buildFallbackIntelligence(input).summary,
        keyTopics: Array.isArray(parsed.keyTopics)
          ? parsed.keyTopics.map(String).slice(0, 8)
          : [],
        suggestedQuestions: Array.isArray(parsed.suggestedQuestions)
          ? parsed.suggestedQuestions.map(String).slice(0, 4)
          : [],
      };
    } catch {
      return buildFallbackIntelligence(input);
    }
  }

  async generateGroundedAnswer(input: {
    question: string;
    history: Array<{ role: "user" | "assistant"; content: string }>;
    sources: RetrievedSourceForLlm[];
  }): Promise<RawGroundedAnswer> {
    if (!this.client) {
      throw new Error(
        "GEMINI_API_KEY is not configured in .env. Set GEMINI_API_KEY (or switch LLM_PROVIDER=ollama) to answer questions."
      );
    }

    const sourcesText = input.sources.map(buildSourceBlock).join("\n\n");
    const recentHistory = input.history
      .slice(-4)
      .map((m) => `${m.role.toUpperCase()}: ${m.content}`)
      .join("\n");

    const systemInstruction = [
      "You are a precision document verification assistant. Users make real legal, financial, and operational decisions from your answers.",
      "STRICT RULES:",
      "1. Answer ONLY using facts explicitly stated in the provided SOURCE [1]..[N] blocks.",
      "2. NEVER extrapolate, assume, or bring in outside knowledge. A wrong answer is worse than no answer.",
      "3. Every factual claim or table value in answerMarkdown MUST include inline bracket citations like [1] or [2] matching the exact SOURCE number.",
      "4. If the sources do not contain enough information to answer the question reliably, set status to 'insufficient_evidence', explain clearly what is missing or not stated in the active documents, and leave citedSourceNumbers empty unless noting what related topic WAS found.",
      "5. If the sources answer part of the question but omit another part, set status to 'partial', answer the supported part with citations, and explicitly state what could not be verified.",
      "6. When citing tabular data, preserve exact numbers, units, and conditions; use Markdown tables when helpful.",
    ].join("\n");

    const userPrompt = [
      recentHistory ? `RECENT CONVERSATION:\n${recentHistory}\n` : "",
      `SOURCES:\n${sourcesText}`,
      ``,
      `USER QUESTION: ${input.question}`,
    ]
      .filter(Boolean)
      .join("\n");

    const response = await this.client.models.generateContent({
      model: this.model,
      contents: userPrompt,
      config: {
        systemInstruction,
        temperature: 0.0,
        responseMimeType: "application/json",
        responseSchema: ANSWER_RESPONSE_SCHEMA,
      },
    });

    const parsed = JSON.parse(response.text || "{}") as Partial<RawGroundedAnswer>;
    const status: AnswerStatus =
      parsed.status === "answered" ||
      parsed.status === "partial" ||
      parsed.status === "insufficient_evidence"
        ? parsed.status
        : "insufficient_evidence";

    return {
      status,
      answerMarkdown:
        typeof parsed.answerMarkdown === "string" && parsed.answerMarkdown.trim()
          ? parsed.answerMarkdown.trim()
          : "I could not verify an answer from the active documents.",
      citedSourceNumbers: Array.isArray(parsed.citedSourceNumbers)
        ? parsed.citedSourceNumbers.map(Number).filter(Number.isInteger)
        : [],
    };
  }

  async checkHealth(): Promise<{ ok: boolean; detail: string }> {
    if (!this.apiKey || this.apiKey === "your-gemini-api-key-here") {
      return { ok: false, detail: "GEMINI_API_KEY not configured" };
    }
    return { ok: true, detail: `Configured (${this.model})` };
  }
}

export class OllamaLlmProvider implements LlmProvider {
  private readonly baseUrl: string;
  private readonly model: string;

  constructor(baseUrl = env.OLLAMA_BASE_URL, model = env.OLLAMA_CHAT_MODEL) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.model = model;
  }

  async generateDocumentIntelligence(input: {
    title: string;
    fileName: string;
    outline: OutlineItem[];
    sampleChunks: string[];
  }): Promise<GeneratedIntelligence> {
    return buildFallbackIntelligence(input);
  }

  async generateGroundedAnswer(input: {
    question: string;
    history: Array<{ role: "user" | "assistant"; content: string }>;
    sources: RetrievedSourceForLlm[];
  }): Promise<RawGroundedAnswer> {
    const sourcesText = input.sources.map(buildSourceBlock).join("\n\n");
    const response = await fetch(`${this.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        stream: false,
        format: "json",
        options: { temperature: 0 },
        messages: [
          {
            role: "system",
            content:
              'Answer ONLY from SOURCES. Return JSON: {"status":"answered"|"partial"|"insufficient_evidence","answerMarkdown":"...","citedSourceNumbers":[1]}. Cite claims with [1]. If unsupported, return insufficient_evidence.',
          },
          {
            role: "user",
            content: `SOURCES:\n${sourcesText}\n\nQUESTION: ${input.question}`,
          },
        ],
      }),
    });

    if (!response.ok) {
      throw new Error(`Ollama chat failed (${response.status})`);
    }
    const data = (await response.json()) as {
      message?: { content?: string };
    };
    const parsed = JSON.parse(data.message?.content || "{}") as Partial<RawGroundedAnswer>;
    return {
      status:
        parsed.status === "answered" ||
        parsed.status === "partial" ||
        parsed.status === "insufficient_evidence"
          ? parsed.status
          : "insufficient_evidence",
      answerMarkdown:
        parsed.answerMarkdown || "I could not verify an answer from your active documents.",
      citedSourceNumbers: Array.isArray(parsed.citedSourceNumbers)
        ? parsed.citedSourceNumbers.map(Number).filter(Number.isInteger)
        : [],
    };
  }

  async checkHealth(): Promise<{ ok: boolean; detail: string }> {
    try {
      const res = await fetch(`${this.baseUrl}/api/tags`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) {
        return { ok: false, detail: `Ollama HTTP ${res.status}` };
      }
      const data = (await res.json()) as { models?: Array<{ name: string }> };
      const models = (data.models || []).map((m) => m.name);
      const hasModel = models.some(
        (m) => m === this.model || m.startsWith(`${this.model}:`)
      );
      return hasModel
        ? { ok: true, detail: `Ollama local LLM (${this.model})` }
        : {
            ok: false,
            detail: `Ollama reachable, but chat model "${this.model}" is not pulled`,
          };
    } catch (err) {
      return {
        ok: false,
        detail: `Ollama unreachable at ${this.baseUrl}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      };
    }
  }
}
