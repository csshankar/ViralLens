import express from "express";
import { createApp } from "./app";
import { env } from "./config/env";
import { runMigrations } from "./db/migrate";

let migrationPromise: Promise<void> | null = null;
function ensureMigrated(): Promise<void> {
  if (!migrationPromise) {
    migrationPromise = runMigrations().catch((err) => {
      migrationPromise = null;
      throw err;
    });
  }
  return migrationPromise;
}

const server = express();
server.use(async (req, _res, next) => {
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
server.use(createApp());

export default server;

if (!process.env.VERCEL && require.main === module) {
  ensureMigrated()
    .then(() => {
      server.listen(env.API_PORT, () => {
        console.log(`[api] ViralLens Express API listening on http://localhost:${env.API_PORT}`);
      });
    })
    .catch((err) => {
      console.error("[api] Failed to start:", err);
      process.exit(1);
    });
}
