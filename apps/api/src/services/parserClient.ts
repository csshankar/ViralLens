import { ParseResult, ParseResultSchema } from "@virallens/shared";
import { env } from "../config/env";

export interface ParserClient {
  parseFile(input: { filePath: string; mimeType: string; filename: string }): Promise<ParseResult>;
  checkHealth(): Promise<{ ok: boolean; detail: string }>;
}

export class HttpParserClient implements ParserClient {
  private readonly baseUrl: string;

  constructor(baseUrl = env.PARSER_URL) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }

  async parseFile(input: { filePath: string; mimeType: string; filename: string }): Promise<ParseResult> {
    const response = await fetch(`${this.baseUrl}/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({
        file_path: input.filePath,
        mime_type: input.mimeType,
        filename: input.filename,
      }),
    });
    if (!response.ok) {
      throw new Error(`Parser error (${response.status}): ${await response.text()}`);
    }
    return ParseResultSchema.parse(await response.json());
  }

  async checkHealth(): Promise<{ ok: boolean; detail: string }> {
    try {
      const res = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(3000) });
      return res.ok ? { ok: true, detail: "Ready" } : { ok: false, detail: `Parser HTTP ${res.status}` };
    } catch (err) {
      return {
        ok: false,
        detail: `Parser unreachable at ${this.baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
