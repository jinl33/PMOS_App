/**
 * Integration-test database bootstrap (runs once in the main Vitest process).
 *
 * - Uses TEST_DATABASE_URL (default: local Docker `pmos_tracker_test`).
 * - Refuses any non-local host and any database name not ending in `_test`,
 *   so integration tests can never truncate dev or production data.
 * - Creates the database if missing, then applies migrations via db/migrate.ts.
 */
import { execFileSync } from "node:child_process";
import pg from "pg";

export const DEFAULT_TEST_DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/pmos_tracker_test";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export default async function setup(): Promise<void> {
  const testUrl = process.env.TEST_DATABASE_URL || DEFAULT_TEST_DATABASE_URL;
  const url = new URL(testUrl);
  const dbName = decodeURIComponent(url.pathname.slice(1));
  if (!LOCAL_HOSTS.has(url.hostname) || url.searchParams.has("host")) {
    throw new Error("Integration tests refuse non-local databases (TEST_DATABASE_URL host must be localhost).");
  }
  if (!/^[a-z0-9_]+_test$/.test(dbName)) {
    throw new Error("Integration test database name must match /^[a-z0-9_]+_test$/.");
  }

  const adminUrl = new URL(testUrl);
  adminUrl.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  try {
    await admin.connect();
  } catch {
    throw new Error("Integration tests need local Postgres. Run `docker compose up -d db` first.");
  }
  try {
    const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (exists.rowCount === 0) await admin.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.end();
  }

  execFileSync("npx", ["tsx", "db/migrate.ts"], {
    env: { ...process.env, DATABASE_URL: testUrl, DATABASE_SSL: "false" },
    stdio: "inherit",
  });
}
