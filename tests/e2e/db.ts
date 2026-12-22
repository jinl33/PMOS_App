/**
 * Dedicated E2E database helpers. Only ever touches `pmos_tracker_e2e_test` on a
 * local Postgres host. Never touches the dev DB, never prints the DATABASE_URL.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { Client } from "pg";
import { E2E_DB_NAME, assertSafeE2eDbName, e2eDatabaseUrl, e2eServerEnv, redact } from "./env";

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");

export type SeedScenario = "transition-60" | "guardrail-92";

function runNpm(args: string[]): void {
  try {
    execFileSync("npm", args, {
      cwd: PROJECT_ROOT,
      env: { ...process.env, ...e2eServerEnv() },
      stdio: "pipe",
      timeout: 120_000,
    });
  } catch (err) {
    const e = err as { stdout?: Buffer; stderr?: Buffer; message?: string };
    const detail = redact(`${e.stdout?.toString() ?? ""}\n${e.stderr?.toString() ?? ""}`).slice(-4000);
    throw new Error(`npm ${args.join(" ")} failed against the E2E DB:\n${detail}`);
  }
}

/** Create the E2E database on the local server if it does not exist yet. */
export async function ensureE2eDatabase(): Promise<void> {
  assertSafeE2eDbName(E2E_DB_NAME);
  const admin = new Client({ connectionString: e2eDatabaseUrl("postgres") });
  await admin.connect();
  try {
    const found = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [E2E_DB_NAME]);
    if (found.rowCount === 0) {
      // Identifier is a fixed constant validated above; quoted for safety.
      await admin.query(`CREATE DATABASE "${E2E_DB_NAME}"`);
    }
  } finally {
    await admin.end();
  }
}

export function migrateE2eDatabase(): void {
  runNpm(["run", "db:migrate"]);
}

export function seedE2e(scenario: SeedScenario = "transition-60"): void {
  runNpm(["run", "db:seed", "--", `--scenario=${scenario}`]);
}

/** Run SQL against the E2E DB only (used to build fixture states such as "no data"). */
export async function withE2eDb<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  assertSafeE2eDbName(E2E_DB_NAME);
  const client = new Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    const { rows } = await client.query<{ db: string }>("SELECT current_database() AS db");
    if (rows[0]?.db !== E2E_DB_NAME) throw new Error("Connected to an unexpected database; refusing.");
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Remove every user row (logs, regimens, briefs, push) from the E2E DB. */
export async function clearE2eData(): Promise<void> {
  await withE2eDb(async (c) => {
    await c.query("DELETE FROM daily_logs");
    await c.query("DELETE FROM regimens");
    await c.query("DELETE FROM generated_briefs");
    await c.query("DELETE FROM push_subscriptions");
  });
}
