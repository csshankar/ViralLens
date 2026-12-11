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

  router.get("/", async (req, res) => {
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

    const geminiApiKey = req.header("x-gemini-api-key") || undefined;
    const verifyLive = req.query.verify === "1";

    let [parserCheck, embedCheck, llmCheck] = await Promise.all([
      deps.parser.checkHealth(),
      deps.embeddings.checkHealth(geminiApiKey),
      deps.llm.checkHealth(geminiApiKey),
    ]);

    if (verifyLive) {
      const [liveEmbed, liveLlm] = await Promise.all([
        embedCheck.ok
          ? deps.embeddings
              .embed(["ping"], "query", geminiApiKey)
              .then(() => ({ ok: true, detail: `Verified live (${deps.embeddings.modelName})` }))
              .catch((err) => ({
                ok: false,
                detail: err instanceof Error ? err.message : String(err),
              }))
          : Promise.resolve(embedCheck),
        llmCheck.ok && deps.llm.verifyConnection
          ? deps.llm.verifyConnection(geminiApiKey)
          : Promise.resolve(llmCheck),
      ]);
      embedCheck = liveEmbed;
      llmCheck = liveLlm;
    }

    const allOk = dbCheck.ok && parserCheck.ok && embedCheck.ok && llmCheck.ok;
    res.status(200).json({
      ok: allOk,
      services: {
        database: dbCheck,
        parser: parserCheck,
        embeddings: {
          ...embedCheck,
          model: deps.embeddings.modelName,
          dimensions: deps.embeddings.dimensions,
          localOnly: deps.embeddings.isLocal ?? true,
        },
        llm: llmCheck,
      },
    });
  });

  return router;
}
