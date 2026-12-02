/**
 * Ordered, idempotent SQL migration runner: `npm run db:migrate`.
 *
 * - Applies db/migrations/*.sql in lexical filename order.
 * - Tracks applied files in schema_migrations; already-applied files are skipped.
 * - Each file and its tracking row commit in one transaction.
 * - A session-level advisory lock serializes concurrent runs.
 * - Exit code 1 on any failure. The pool is always closed.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closePool, getPool } from "./index";

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");
/** Arbitrary app-wide key for pg_advisory_lock ("PMOS" + 1). */
const MIGRATION_LOCK_KEY = 0x504d4f53_01;

async function migrate(): Promise<void> {
  const client = await getPool().connect();
  let locked = false;
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    locked = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename   TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
    const { rows } = await client.query<{ filename: string }>("SELECT filename FROM schema_migrations");
    const alreadyApplied = new Set(rows.map((r) => r.filename));

    let applied = 0;
    let skipped = 0;
    for (const file of files) {
      if (alreadyApplied.has(file)) {
        skipped += 1;
        console.log(`  skip   ${file}`);
        continue;
      }
      const sqlText = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sqlText);
        await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      applied += 1;
      console.log(`  apply  ${file}`);
    }

    console.log(`applied ${applied} / skipped ${skipped}`);
  } finally {
    if (locked) {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => undefined);
    }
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
