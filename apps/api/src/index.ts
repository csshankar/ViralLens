import app, { ensureMigrated } from "./app";
import { env } from "./config/env";

export default app;

if (!process.env.VERCEL && require.main === module) {
  ensureMigrated()
    .then(() => {
      app.listen(env.API_PORT, () => {
        console.log(`[api] ViralLens Express API listening on http://localhost:${env.API_PORT}`);
      });
    })
    .catch((err) => {
      console.error("[api] Failed to start:", err);
      process.exit(1);
    });
}
