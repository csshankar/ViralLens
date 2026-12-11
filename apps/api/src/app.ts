import cookieParser from "cookie-parser";
import cors from "cors";
import express, { NextFunction, Request, Response } from "express";
import helmet from "helmet";
import { env } from "./config/env";
import { runMigrations } from "./db/migrate";
import { requireSameOriginOnMutate } from "./middleware/auth";
import {
  EmbeddingProvider,
  GeminiEmbeddingProvider,
  OllamaEmbeddingProvider,
} from "./providers/embedding";
import {
  GeminiLlmProvider,
  LlmProvider,
  OllamaLlmProvider,
} from "./providers/llm";
import { createAuthRouter } from "./routes/auth";
import { createChatRouter } from "./routes/chat";
import { createDocumentsRouter } from "./routes/documents";
import { createHealthRouter } from "./routes/health";
import { DeletionService } from "./services/deletionService";
import { DocumentRepository } from "./services/documentRepository";
import { IngestionService } from "./services/ingestionService";
import { HttpParserClient, ParserClient } from "./services/parserClient";
import { QaService } from "./services/qaService";
import { RetrievalService } from "./services/retrievalService";
import { StorageService } from "./services/storageService";

export interface AppDependencies {
  parser?: ParserClient;
  embeddings?: EmbeddingProvider;
  llm?: LlmProvider;
  storage?: StorageService;
}

let migrationPromise: Promise<void> | null = null;
export function ensureMigrated(): Promise<void> {
  if (!migrationPromise) {
    migrationPromise = runMigrations().catch((err) => {
      migrationPromise = null;
      throw err;
    });
  }
  return migrationPromise;
}

export function createApp(deps?: AppDependencies) {
  const storage = deps?.storage ?? new StorageService();
  storage.ensureRoot();

  const parser = deps?.parser ?? new HttpParserClient();
  const embeddings =
    deps?.embeddings ??
    (env.EMBEDDING_PROVIDER === "ollama"
      ? new OllamaEmbeddingProvider()
      : new GeminiEmbeddingProvider());
  const llm =
    deps?.llm ??
    (env.LLM_PROVIDER === "ollama"
      ? new OllamaLlmProvider()
      : new GeminiLlmProvider());

  const repo = new DocumentRepository();
  const ingestion = new IngestionService(
    parser,
    embeddings,
    llm,
    storage,
    repo
  );
  const retrieval = new RetrievalService(embeddings);
  const qa = new QaService(retrieval, llm);
  const deletion = new DeletionService(storage);

  const app = express();

  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(",").map((s) => s.trim()),
      credentials: true,
      allowedHeaders: ["Content-Type", "X-Gemini-Api-Key"],
    })
  );
  app.use(express.json({ limit: "2mb" }));
  app.use(cookieParser());
  app.use(requireSameOriginOnMutate);
  if (!deps) {
    app.use(async (req, _res, next) => {
      if (req.path === "/api/health") {
        next();
        return;
      }
      try {
        await ensureMigrated();
        next();
      } catch (err) {
        next(err);
      }
    });
  }

  app.use("/api/health", createHealthRouter({ parser, embeddings, llm }));
  app.use("/api/auth", createAuthRouter());
  app.use(
    "/api/documents",
    createDocumentsRouter({ repo, ingestion, deletion, storage })
  );
  app.use("/api/chat", createChatRouter(qa));

  app.use(
    (
      err: Error & { statusCode?: number; code?: string },
      _req: Request,
      res: Response,
      _next: NextFunction
    ) => {
      const status =
        err.code === "LIMIT_FILE_SIZE"
          ? 413
          : err.name === "MulterError"
          ? 400
          : err.statusCode && err.statusCode >= 400
          ? err.statusCode
          : 500;
      if (status >= 500) {
        console.error("[api error]", err);
      }
      res.status(status).json({
        error:
          err.code === "LIMIT_FILE_SIZE"
            ? "File exceeds maximum 50 MB limit."
            : err.message || "Internal server error",
      });
    }
  );

  return app;
}

const defaultApp = createApp();
export default defaultApp;
