import { env } from "../config/env";

export interface EmbeddingProvider {
  readonly modelName: string;
  readonly dimensions: number;
  embed(texts: string[], task?: "document" | "query"): Promise<number[][]>;
  checkHealth(): Promise<{ ok: boolean; detail: string }>;
}

export class OllamaEmbeddingProvider implements EmbeddingProvider {
  readonly modelName: string;
  readonly dimensions: number;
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
