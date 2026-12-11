import dotenv from "dotenv";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });
dotenv.config({ path: path.resolve(process.cwd(), "../../.env") });

const nonEmptyUrl = (fallback: string) =>
  z.preprocess(
    (v) => (typeof v === "string" && !v.trim() ? undefined : v),
    z.string().url().default(fallback)
  );

const defaultStorageRoot = process.env.VERCEL
  ? path.join(os.tmpdir(), "virallens-storage")
  : path.resolve(process.cwd(), "../../storage");

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z
    .string()
    .min(1)
    .default(
      process.env.POSTGRES_URL ||
        "postgresql://virallens:virallens_dev_password@localhost:5432/virallens"
    ),
  DATABASE_URL_UNPOOLED: z.string().optional(),
  CORS_ORIGIN: z.string().default("http://localhost:3000"),
  JWT_SECRET: z
    .string()
    .min(16)
    .default("dev-only-jwt-secret-change-me-before-production-use"),
  COOKIE_SECURE: z
    .string()
    .default("false")
    .transform((v) => v === "true"),
  STORAGE_ROOT: z
    .string()
    .default(defaultStorageRoot)
    .transform((v) =>
      process.env.VERCEL && !path.isAbsolute(v) ? defaultStorageRoot : v
    ),
  PARSER_URL: nonEmptyUrl("http://127.0.0.1:8001"),
  EMBEDDING_PROVIDER: z.enum(["gemini", "ollama"]).default("gemini"),
  GEMINI_EMBED_MODEL: z.string().min(1).default("gemini-embedding-001"),
  OLLAMA_BASE_URL: nonEmptyUrl("http://127.0.0.1:11434"),
  OLLAMA_EMBED_MODEL: z.string().min(1).default("embeddinggemma"),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(768),
  GEMINI_API_KEY: z.string().default(""),
  GEMINI_MODEL: z.string().default("gemini-3.5-flash-lite"),
  LLM_PROVIDER: z.enum(["gemini", "ollama"]).default("gemini"),
  OLLAMA_CHAT_MODEL: z.string().default("gemma3"),
  MIN_RETRIEVAL_SCORE: z.coerce.number().min(0).max(1).default(0.22),
});

export type AppEnv = z.infer<typeof EnvSchema>;

export const env: AppEnv = EnvSchema.parse(process.env);
