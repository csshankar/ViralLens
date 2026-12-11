import { GoogleGenAI } from "@google/genai";
import { formatGeminiError } from "./geminiError";
import { env } from "../config/env";

export interface EmbeddingProvider {
  readonly modelName: string;
  readonly dimensions: number;
  readonly isLocal?: boolean;
  embed(texts: string[], task?: "document" | "query", apiKeyOverride?: string): Promise<number[][]>;
  checkHealth(apiKeyOverride?: string): Promise<{ ok: boolean; detail: string }>;
}

export class GeminiEmbeddingProvider implements EmbeddingProvider {
  readonly modelName: string;
  readonly dimensions: number;
  readonly isLocal = false;
  private readonly client: GoogleGenAI | null;

  constructor(
    private readonly apiKey = env.GEMINI_API_KEY,
    modelName = env.GEMINI_EMBED_MODEL,
    dimensions = env.EMBEDDING_DIMENSIONS
  ) {
    this.modelName = modelName;
    this.dimensions = dimensions;
    this.client = apiKey ? new GoogleGenAI({ apiKey }) : null;
  }

  private getClient(apiKeyOverride?: string): GoogleGenAI | null {
    const key = apiKeyOverride?.trim();
    return key ? new GoogleGenAI({ apiKey: key }) : this.client;
  }

  async embed(
    texts: string[],
    task: "document" | "query" = "document",
    apiKeyOverride?: string
  ): Promise<number[][]> {
    if (texts.length === 0) return [];
    const client = this.getClient(apiKeyOverride);
    if (!client) {
      throw new Error("GEMINI_API_KEY is not configured. Add your Gemini API key in Settings or .env.");
    }

    const batchSize = 50;
    const allVectors: number[][] = [];
    const taskType = task === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT";

    for (let i = 0; i < texts.length; i += batchSize) {
      const batch = texts.slice(i, i + batchSize);
      let response;
      try {
        response = await client.models.embedContent({
          model: this.modelName,
          contents: batch,
          config: { outputDimensionality: this.dimensions, taskType },
        });
      } catch (err) {
        throw formatGeminiError(err);
      }

      const items = response.embeddings || [];
      if (items.length !== batch.length) {
        throw new Error(`Gemini returned unexpected embedding count (${items.length} vs ${batch.length})`);
      }
      for (const item of items) {
        const vec = item.values || [];
        if (vec.length !== this.dimensions) {
          throw new Error(
            `Embedding dimension mismatch: expected ${this.dimensions}, got ${vec.length} from ${this.modelName}`
          );
        }
        allVectors.push(vec);
      }
    }
    return allVectors;
  }

  async checkHealth(apiKeyOverride?: string): Promise<{ ok: boolean; detail: string }> {
    const key = apiKeyOverride?.trim() || this.apiKey;
    if (!key || key === "your-gemini-api-key-here") {
      return { ok: false, detail: "GEMINI_API_KEY not configured" };
    }
    return {
      ok: true,
      detail: apiKeyOverride?.trim() ? `Ready (BYOK · ${this.modelName})` : `Ready (${this.modelName})`,
    };
  }
}

export class OllamaEmbeddingProvider implements EmbeddingProvider {
  readonly modelName: string;
  readonly dimensions: number;
  readonly isLocal = true;
  private readonly baseUrl: string;

  constructor(
    baseUrl = env.OLLAMA_BASE_URL,
    modelName = env.OLLAMA_EMBED_MODEL,
    dimensions = env.EMBEDDING_DIMENSIONS
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.modelName = modelName;
    this.dimensions = dimensions;
  }

  async embed(texts: string[], task: "document" | "query" = "document"): Promise<number[][]> {
    if (texts.length === 0) return [];
    const batchSize = 16;
    const allVectors: number[][] = [];
    const prefix = task === "query" ? "task: search result | query: " : "title: none | text: ";

    for (let i = 0; i < texts.length; i += batchSize) {
      const batch = texts.slice(i, i + batchSize).map((t) => `${prefix}${t}`);
      const response = await fetch(`${this.baseUrl}/api/embed`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({ model: this.modelName, input: batch, truncate: true }),
      });
      if (!response.ok) {
        throw new Error(`Ollama embedding request failed (${response.status}): ${await response.text()}`);
      }
      const data = (await response.json()) as { embeddings?: number[][] };
      if (!data.embeddings || data.embeddings.length !== batch.length) {
        throw new Error("Ollama returned unexpected embedding count");
      }
      for (const vec of data.embeddings) {
        if (vec.length !== this.dimensions) {
          throw new Error(
            `Embedding dimension mismatch: expected ${this.dimensions}, got ${vec.length} from ${this.modelName}`
          );
        }
        allVectors.push(vec);
      }
    }
    return allVectors;
  }

  async checkHealth(): Promise<{ ok: boolean; detail: string }> {
    try {
      const res = await fetch(`${this.baseUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return { ok: false, detail: `Ollama HTTP ${res.status}` };
      const data = (await res.json()) as { models?: Array<{ name: string }> };
      const models = (data.models || []).map((m) => m.name);
      const hasModel = models.some(
        (m) => m === this.modelName || m.startsWith(`${this.modelName}:`) || m.includes("embeddinggemma")
      );
      return hasModel
        ? { ok: true, detail: `Ready (${this.modelName})` }
        : { ok: false, detail: `Ollama reachable, but model "${this.modelName}" is not pulled yet` };
    } catch (err) {
      return {
        ok: false,
        detail: `Ollama unreachable at ${this.baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
