import { ParseResult, ParseResultSchema } from "@virallens/shared";
import { env } from "../config/env";

export interface ParserClient {
  parseFile(input: {
    filePath: string;
    mimeType: string;
    filename: string;
  }): Promise<ParseResult>;
  checkHealth(): Promise<{ ok: boolean; detail: string }>;
}

export class HttpParserClient implements ParserClient {
  private readonly baseUrl: string;

  constructor(baseUrl = env.PARSER_URL) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }

  async parseFile(input: {
    filePath: string;
    mimeType: string;
    filename: string;
  }): Promise<ParseResult> {
    const response = await fetch(`${this.baseUrl}/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        file_path: input.filePath,
        mime_type: input.mimeType,
        filename: input.filename,
      }),
    });

    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`Parser error (${response.status}): ${detail}`);
    }

    const raw = await response.json();
    return ParseResultSchema.parse(raw);
  }

  async checkHealth(): Promise<{ ok: boolean; detail: string }> {
    try {
      const res = await fetch(`${this.baseUrl}/health`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) {
        return { ok: false, detail: `Parser HTTP ${res.status}` };
      }
      return { ok: true, detail: "Ready" };
    } catch (err) {
      return {
        ok: false,
        detail: `Parser unreachable at ${this.baseUrl}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      };
    }
  }
}
