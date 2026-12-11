import fs from "node:fs";
import { ParseResult, ParseResultSchema } from "@virallens/shared";
import { env } from "../config/env";

export interface ParserClient {
  parseFile(input: { filePath: string; mimeType: string; filename: string }): Promise<ParseResult>;
  checkHealth(): Promise<{ ok: boolean; detail: string }>;
}

const isLocalhostUrl = (url: string): boolean =>
  /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(url);

export class HttpParserClient implements ParserClient {
  constructor(private readonly explicitBaseUrl?: string) {}

  private resolveUrl(subpath: string): { baseUrl: string; targetUrl: string } {
    const raw = (this.explicitBaseUrl || process.env.PARSER_URL || env.PARSER_URL).trim();
    const normalizedBase = raw.endsWith("/") ? raw : `${raw}/`;
    const cleanPath = subpath.replace(/^\/+/, "");
    return {
      baseUrl: raw.replace(/\/$/, ""),
      targetUrl: new URL(cleanPath, normalizedBase).toString(),
    };
  }

  async parseFile(input: { filePath: string; mimeType: string; filename: string }): Promise<ParseResult> {
    const { baseUrl, targetUrl } = this.resolveUrl("parse");
    const sendInlineContent = Boolean(process.env.VERCEL) || !isLocalhostUrl(baseUrl);
    const body: Record<string, unknown> = {
      mime_type: input.mimeType,
      filename: input.filename,
    };
    if (sendInlineContent) {
      const fileBuf = await fs.promises.readFile(input.filePath);
      body.file_content_base64 = fileBuf.toString("base64");
    } else {
      body.file_path = input.filePath;
    }

    const response = await fetch(targetUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(120_000),
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`Parser error (${response.status}): ${await response.text()}`);
    }
    return ParseResultSchema.parse(await response.json());
  }

  async checkHealth(): Promise<{ ok: boolean; detail: string }> {
    const { baseUrl, targetUrl } = this.resolveUrl("health");
    try {
      const res = await fetch(targetUrl, { signal: AbortSignal.timeout(3000) });
      return res.ok ? { ok: true, detail: "Ready" } : { ok: false, detail: `Parser HTTP ${res.status}` };
    } catch (err) {
      const hint =
        process.env.VERCEL && !process.env.PARSER_URL
          ? " (PARSER_URL service binding not injected)"
          : process.env.VERCEL && isLocalhostUrl(process.env.PARSER_URL || "")
          ? " (PARSER_URL is overridden to localhost in Vercel Env Vars — remove it so the service binding works)"
          : "";
      return {
        ok: false,
        detail: `Parser unreachable at ${baseUrl}: ${err instanceof Error ? err.message : String(err)}${hint}`,
      };
    }
  }
}
