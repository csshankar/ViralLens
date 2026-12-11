import { GoogleGenAI, Type } from "@google/genai";
import { AnswerStatus, DocType, DocTypeSchema, OutlineItem } from "@virallens/shared";
import { env } from "../config/env";
import { formatGeminiError } from "./geminiError";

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
  generateDocumentIntelligence(
    input: {
      title: string;
      fileName: string;
      outline: OutlineItem[];
      sampleChunks: string[];
    },
    apiKeyOverride?: string
  ): Promise<GeneratedIntelligence>;
  generateGroundedAnswer(
    input: {
      question: string;
      history: Array<{ role: "user" | "assistant"; content: string }>;
      sources: RetrievedSourceForLlm[];
    },
    apiKeyOverride?: string
  ): Promise<RawGroundedAnswer>;
  checkHealth(apiKeyOverride?: string): Promise<{ ok: boolean; detail: string }>;
  verifyConnection?(apiKeyOverride?: string): Promise<{ ok: boolean; detail: string }>;
}

const INTELLIGENCE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    docType: { type: Type.STRING, enum: ["contract", "policy", "manual", "report", "spreadsheet", "other"] },
    summary: { type: Type.STRING },
    keyTopics: { type: Type.ARRAY, items: { type: Type.STRING } },
    suggestedQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ["docType", "summary", "keyTopics", "suggestedQuestions"],
};

const ANSWER_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    status: { type: Type.STRING, enum: ["answered", "partial", "insufficient_evidence"] },
    answerMarkdown: { type: Type.STRING },
    citedSourceNumbers: { type: Type.ARRAY, items: { type: Type.INTEGER } },
  },
  required: ["status", "answerMarkdown", "citedSourceNumbers"],
};

function inferDocType(title: string, fileName: string, sample: string): DocType {
  const hay = `${title} ${fileName} ${sample.slice(0, 1200)}`.toLowerCase();
  if (/\.(xlsx|csv)$/i.test(fileName)) return "spreadsheet";
  if (/(agreement|contract|msa|nda|indemnif|termination|liability|clause)/.test(hay)) return "contract";
  if (/(policy|handbook|compliance|guideline|procedure|leave|hr )/.test(hay)) return "policy";
  if (/(manual|installation|troubleshooting|reference guide|api|setup)/.test(hay)) return "manual";
  if (/(report|quarterly|annual|revenue|q[1-4]|forecast|audit)/.test(hay)) return "report";
  return "other";
}

export function buildFallbackIntelligence(input: {
  title: string;
  fileName: string;
  outline: OutlineItem[];
  sampleChunks: string[];
}): GeneratedIntelligence {
  const joined = input.sampleChunks.join("\n").trim();
  const keyTopics = Array.from(new Set(input.outline.map((o) => o.title.trim()).filter(Boolean))).slice(0, 6);
  const preview = joined.slice(0, 320).replace(/\s+/g, " ").trim();
  return {
    docType: inferDocType(input.title, input.fileName, joined),
    summary: keyTopics.length > 0
      ? `Covers ${keyTopics.slice(0, 4).join(", ")}. ${preview ? `${preview}...` : ""}`
      : preview || `Uploaded document "${input.title}".`,
    keyTopics,
    suggestedQuestions: (keyTopics.length > 0 ? keyTopics.slice(0, 3) : [input.title]).map(
      (t) => `What does this document specify about ${t}?`
    ),
  };
}

function buildSourceBlock(s: RetrievedSourceForLlm): string {
  const page = s.pageStart
    ? s.pageEnd && s.pageEnd !== s.pageStart ? `pages ${s.pageStart}-${s.pageEnd}` : `page ${s.pageStart}`
    : "page unknown";
  const header = [
    `SOURCE [${s.sourceNumber}]`,
    `doc="${s.documentTitle}"`,
    `version=v${s.versionNumber}`,
    page,
    s.sectionPath ? `section="${s.sectionPath}"` : null,
    s.tableTitle ? `table="${s.tableTitle}"` : null,
    `type=${s.chunkType}`,
  ].filter(Boolean).join(" | ");
  return `${header}\n${s.content}`;
}

const parseRawAnswer = (jsonText: string | undefined): RawGroundedAnswer => {
  const parsed = JSON.parse(jsonText || "{}") as Partial<RawGroundedAnswer>;
  const status: AnswerStatus =
    parsed.status === "answered" || parsed.status === "partial" || parsed.status === "insufficient_evidence"
      ? parsed.status
      : "insufficient_evidence";
  return {
    status,
    answerMarkdown: typeof parsed.answerMarkdown === "string" && parsed.answerMarkdown.trim()
      ? parsed.answerMarkdown.trim()
      : "I could not verify an answer from the active documents.",
    citedSourceNumbers: Array.isArray(parsed.citedSourceNumbers)
      ? parsed.citedSourceNumbers.map(Number).filter(Number.isInteger)
      : [],
  };
};

export class GeminiLlmProvider implements LlmProvider {
  private readonly client: GoogleGenAI | null;

  constructor(private readonly apiKey = env.GEMINI_API_KEY, private readonly model = env.GEMINI_MODEL) {
    this.client = apiKey ? new GoogleGenAI({ apiKey }) : null;
  }

  private getClient(apiKeyOverride?: string): GoogleGenAI | null {
    const key = apiKeyOverride?.trim();
    return key ? new GoogleGenAI({ apiKey: key }) : this.client;
  }

  async generateDocumentIntelligence(
    input: {
      title: string;
      fileName: string;
      outline: OutlineItem[];
      sampleChunks: string[];
    },
    apiKeyOverride?: string
  ): Promise<GeneratedIntelligence> {
    const client = this.getClient(apiKeyOverride);
    if (!client) return buildFallbackIntelligence(input);

    const outlineText = input.outline.length
      ? input.outline.slice(0, 25).map((o) => `- ${"  ".repeat(o.level - 1)}${o.title} (p.${o.page ?? "?"})`).join("\n")
      : "(No headings detected)";
    const excerpts = input.sampleChunks.slice(0, 8).map((c, i) => `--- Excerpt ${i + 1} ---\n${c.slice(0, 1200)}`).join("\n\n");
    const prompt = [
      `Analyze "${input.title}" (${input.fileName}) strictly from the outline and excerpts below.`,
      `Return docType (contract|policy|manual|report|spreadsheet|other), concise 3-4 sentence summary, 4-7 keyTopics, and 3 concrete suggestedQuestions.`,
      `\nOUTLINE:\n${outlineText}\n\nEXCERPTS:\n${excerpts}`,
    ].join("\n");

    try {
      const response = await client.models.generateContent({
        model: this.model,
        contents: prompt,
        config: { temperature: 0.1, responseMimeType: "application/json", responseSchema: INTELLIGENCE_RESPONSE_SCHEMA },
      });
      const parsed = JSON.parse(response.text || "{}") as Partial<GeneratedIntelligence>;
      const validType = DocTypeSchema.safeParse(parsed.docType);
      const fallback = buildFallbackIntelligence(input);
      return {
        docType: validType.success ? validType.data : "other",
        summary: typeof parsed.summary === "string" && parsed.summary.trim() ? parsed.summary.trim() : fallback.summary,
        keyTopics: Array.isArray(parsed.keyTopics) ? parsed.keyTopics.map(String).slice(0, 8) : [],
        suggestedQuestions: Array.isArray(parsed.suggestedQuestions) ? parsed.suggestedQuestions.map(String).slice(0, 4) : [],
      };
    } catch (err) {
      console.warn("[gemini] generateDocumentIntelligence fallback:", formatGeminiError(err).message);
      return buildFallbackIntelligence(input);
    }
  }

  async generateGroundedAnswer(
    input: {
      question: string;
      history: Array<{ role: "user" | "assistant"; content: string }>;
      sources: RetrievedSourceForLlm[];
    },
    apiKeyOverride?: string
  ): Promise<RawGroundedAnswer> {
    const client = this.getClient(apiKeyOverride);
    if (!client) {
      throw new Error("GEMINI_API_KEY is not configured. Add your Gemini API key in Settings or .env.");
    }
    const sourcesText = input.sources.map(buildSourceBlock).join("\n\n");
    const recentHistory = input.history.slice(-4).map((m) => `${m.role.toUpperCase()}: ${m.content}`).join("\n");
    const systemInstruction = [
      "You are a precision document verification assistant.",
      "1. Answer ONLY using facts explicitly stated in SOURCE [1]..[N]. Never extrapolate.",
      "2. Every factual claim or table value in answerMarkdown MUST include inline citations like [1] or [2].",
      "3. If sources lack enough evidence, set status='insufficient_evidence', explain what is missing, and leave citedSourceNumbers empty.",
      "4. If only part of the question is supported, set status='partial', cite supported facts, and state what is unverified.",
      "5. Preserve exact numbers, units, and Markdown tables when citing tabular data.",
    ].join("\n");

    let response;
    try {
      response = await client.models.generateContent({
        model: this.model,
        contents: [recentHistory ? `RECENT CONVERSATION:\n${recentHistory}\n` : "", `SOURCES:\n${sourcesText}`, `USER QUESTION: ${input.question}`].filter(Boolean).join("\n"),
        config: { systemInstruction, temperature: 0.0, responseMimeType: "application/json", responseSchema: ANSWER_RESPONSE_SCHEMA },
      });
    } catch (err) {
      throw formatGeminiError(err);
    }
    return parseRawAnswer(response.text);
  }

  async checkHealth(apiKeyOverride?: string): Promise<{ ok: boolean; detail: string }> {
    const key = apiKeyOverride?.trim() || this.apiKey;
    if (!key || key === "your-gemini-api-key-here") {
      return { ok: false, detail: "GEMINI_API_KEY not configured" };
    }
    return {
      ok: true,
      detail: apiKeyOverride?.trim() ? `Configured (BYOK · ${this.model})` : `Configured (${this.model})`,
    };
  }

  async verifyConnection(apiKeyOverride?: string): Promise<{ ok: boolean; detail: string }> {
    const client = this.getClient(apiKeyOverride);
    if (!client) {
      return { ok: false, detail: "GEMINI_API_KEY not configured" };
    }
    try {
      await client.models.generateContent({
        model: this.model,
        contents: "ok",
        config: { maxOutputTokens: 1, temperature: 0 },
      });
      return {
        ok: true,
        detail: apiKeyOverride?.trim()
          ? `Verified live (${this.model} · BYOK)`
          : `Verified live (${this.model})`,
      };
    } catch (err) {
      const formatted = formatGeminiError(err);
      return { ok: false, detail: formatted.message };
    }
  }
}

export class OllamaLlmProvider implements LlmProvider {
  private readonly baseUrl: string;

  constructor(baseUrl = env.OLLAMA_BASE_URL, private readonly model = env.OLLAMA_CHAT_MODEL) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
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
    const response = await fetch(`${this.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({
        model: this.model,
        stream: false,
        format: "json",
        options: { temperature: 0 },
        messages: [
          {
            role: "system",
            content: 'Answer ONLY from SOURCES. Return JSON: {"status":"answered"|"partial"|"insufficient_evidence","answerMarkdown":"...","citedSourceNumbers":[1]}. Cite claims with [1]. If unsupported, return insufficient_evidence.',
          },
          { role: "user", content: `SOURCES:\n${input.sources.map(buildSourceBlock).join("\n\n")}\n\nQUESTION: ${input.question}` },
        ],
      }),
    });
    if (!response.ok) throw new Error(`Ollama chat failed (${response.status})`);
    const data = (await response.json()) as { message?: { content?: string } };
    return parseRawAnswer(data.message?.content);
  }

  async checkHealth(): Promise<{ ok: boolean; detail: string }> {
    try {
      const res = await fetch(`${this.baseUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return { ok: false, detail: `Ollama HTTP ${res.status}` };
      const data = (await res.json()) as { models?: Array<{ name: string }> };
      const models = (data.models || []).map((m) => m.name);
      const hasModel = models.some((m) => m === this.model || m.startsWith(`${this.model}:`));
      return hasModel
        ? { ok: true, detail: `Ollama local LLM (${this.model})` }
        : { ok: false, detail: `Ollama reachable, but chat model "${this.model}" is not pulled` };
    } catch (err) {
      return {
        ok: false,
        detail: `Ollama unreachable at ${this.baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
