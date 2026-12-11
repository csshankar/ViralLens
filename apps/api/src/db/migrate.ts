import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { env } from "../config/env";
import { normalizePgConnectionString, pool } from "./pool";

export async function runMigrations(): Promise<void> {
  // Neon best practice: use direct (unpooled) connection for schema migrations when provided
  const directUrl = env.DATABASE_URL_UNPOOLED?.trim();
  const migrationPool =
    directUrl && directUrl !== env.DATABASE_URL
      ? new Pool({ connectionString: normalizePgConnectionString(directUrl), max: 1 })
      : pool;

  try {
    await migrationPool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const candidateDirs = [
      path.resolve(__dirname, "migrations"),
      path.resolve(process.cwd(), "src/db/migrations"),
      path.resolve(process.cwd(), "apps/api/src/db/migrations"),
    ];
    const migrationsDir = candidateDirs.find((dir) => fs.existsSync(dir));
    if (!migrationsDir) {
      console.warn("[migrate] Migrations directory not found in bundle; skipping auto-migration.");
      return;
    }
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      const existing = await migrationPool.query(
        "SELECT 1 FROM schema_migrations WHERE filename = $1",
        [file]
      );
      if (existing.rowCount && existing.rowCount > 0) {
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      const client = await migrationPool.connect();
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`[migrate] Applied ${file}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }
  } finally {
    if (migrationPool !== pool) {
      await migrationPool.end();
    }
  }
}

if (require.main === module) {
  runMigrations()
    .then(async () => {
      await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error("[migrate] Failed:", err);
      await pool.end();
      process.exit(1);
    });
}
