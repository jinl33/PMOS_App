/**
 * Ordered, idempotent SQL migration runner: `npm run db:migrate`.
 *
 * - Applies db/migrations/*.sql in lexical filename order.
 * - Tracks applied files in schema_migrations (filename, applied_at, checksum).
 * - Each file runs in its own transaction holding pg_advisory_xact_lock, and
 *   re-checks schema_migrations under that lock, so concurrent runners are
 *   safe. Transaction-scoped locks also work through Neon's PgBouncer
 *   transaction-mode `-pooler` endpoint (session locks do not).
 * - checksum = sha256(file contents). An applied file whose contents changed
 *   aborts the run (exit 1). Legacy rows with a NULL checksum are backfilled.
 * - Exit code 1 on any failure. The pool is always closed.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { closePool, getPool } from "./index";

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");
/** Arbitrary app-wide key for pg_advisory_xact_lock ("PMOS" + 1). */
const MIGRATION_LOCK_KEY = 0x504d4f53_01;

type Outcome = "applied" | "skipped" | "backfilled";

class ChecksumMismatchError extends Error {}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Runs `fn` in a transaction that holds the migration advisory lock. */
async function inLockedTransaction<T>(client: pg.PoolClient, fn: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK_KEY]);
    const result = await fn();
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

async function ensureTrackingTable(client: pg.PoolClient): Promise<void> {
  await inLockedTransaction(client, async () => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename   TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        checksum   TEXT
      )
    `);
    // Upgrades tables created before the checksum column existed.
    await client.query("ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum TEXT");
  });
}

async function migrateFile(client: pg.PoolClient, file: string): Promise<Outcome> {
  const sqlText = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
  const checksum = sha256Hex(sqlText);

  return inLockedTransaction(client, async () => {
    // Re-check under the lock: another runner may have applied it meanwhile.
    const { rows } = await client.query<{ checksum: string | null }>(
      "SELECT checksum FROM schema_migrations WHERE filename = $1",
      [file],
    );
    const existing = rows[0];
    if (existing) {
      if (existing.checksum === null) {
        await client.query("UPDATE schema_migrations SET checksum = $2 WHERE filename = $1", [file, checksum]);
        return "backfilled";
      }
      if (existing.checksum !== checksum) {
        throw new ChecksumMismatchError(
          `Checksum mismatch for already-applied migration ${file} ` +
            `(stored ${existing.checksum.slice(0, 12)}…, file ${checksum.slice(0, 12)}…). ` +
            `Applied migrations must never be edited; restore the file and add a new migration instead.`,
        );
      }
      return "skipped";
    }

    try {
      await client.query(sqlText);
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    await client.query("INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)", [file, checksum]);
    return "applied";
  });
}

async function migrate(): Promise<void> {
  const client = await getPool().connect();
  try {
    await ensureTrackingTable(client);
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();

    const counts: Record<Outcome, number> = { applied: 0, skipped: 0, backfilled: 0 };
    for (const file of files) {
      const outcome = await migrateFile(client, file);
      counts[outcome] += 1;
      const label = outcome === "applied" ? "apply" : "skip ";
      console.log(`  ${label}  ${file}${outcome === "backfilled" ? " (checksum backfilled)" : ""}`);
    }

    const skipped = counts.skipped + counts.backfilled;
    console.log(
      `applied ${counts.applied} / skipped ${skipped}` +
        (counts.backfilled > 0 ? ` (checksums backfilled: ${counts.backfilled})` : ""),
    );
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  try {
    await migrate();
  } catch (err) {
    console.error(`db:migrate failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  } finally {
    await closePool().catch(() => undefined);
  }
}

void main();
