import { Router } from "express";
import { pool } from "../db/pool";
import { EmbeddingProvider } from "../providers/embedding";
import { LlmProvider } from "../providers/llm";
import { ParserClient } from "../services/parserClient";

export function createHealthRouter(deps: {
  parser: ParserClient;
  embeddings: EmbeddingProvider;
  llm: LlmProvider;
}): Router {
  const router = Router();

  router.get("/", async (_req, res) => {
    let dbCheck = { ok: false, detail: "Unchecked" };
    try {
      await pool.query("SELECT 1");
      const ext = await pool.query(
        "SELECT extname FROM pg_extension WHERE extname = 'vector'"
      );
      dbCheck =
        ext.rowCount && ext.rowCount > 0
          ? { ok: true, detail: "PostgreSQL + pgvector ready" }
          : { ok: false, detail: "pgvector extension missing" };
    } catch (err) {
      dbCheck = {
        ok: false,
        detail: err instanceof Error ? err.message : "Database unreachable",
      };
    }

    const [parserCheck, embedCheck, llmCheck] = await Promise.all([
      deps.parser.checkHealth(),
      deps.embeddings.checkHealth(),
      deps.llm.checkHealth(),
    ]);

    const allOk = dbCheck.ok && parserCheck.ok && embedCheck.ok && llmCheck.ok;
    res.status(allOk ? 200 : 200).json({
      ok: allOk,
      services: {
        database: dbCheck,
        parser: parserCheck,
        embeddings: {
          ...embedCheck,
          model: deps.embeddings.modelName,
          dimensions: deps.embeddings.dimensions,
          localOnly: true,
        },
        llm: llmCheck,
      },
    });
  });

  return router;
}
