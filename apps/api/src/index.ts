import { createApp } from "./app";
import { env } from "./config/env";
import { runMigrations } from "./db/migrate";

async function start() {
  await runMigrations();
  const app = createApp();
  app.listen(env.API_PORT, () => {
    console.log(`[api] ViralLens Express API listening on http://localhost:${env.API_PORT}`);
  });
}

start().catch((err) => {
  console.error("[api] Failed to start:", err);
  process.exit(1);
});
