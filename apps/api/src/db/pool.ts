import { attachDatabasePool } from "@vercel/functions";
import { Pool, PoolClient, QueryResultRow } from "pg";
import { env } from "../config/env";

export function normalizePgConnectionString(connectionString: string): string {
  return connectionString.replace(
    /([?&]sslmode=)(prefer|require|verify-ca)(?=&|$)/i,
    "$1verify-full"
  );
}

export const pool = new Pool({
  connectionString: normalizePgConnectionString(env.DATABASE_URL),
  max: process.env.VERCEL ? 3 : 10,
  idleTimeoutMillis: 10_000,
});

try {
  attachDatabasePool(pool);
} catch {
  // No-op outside Vercel Fluid compute
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<T[]> {
  const result = await pool.query<T>(text, params);
  return result.rows;
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
