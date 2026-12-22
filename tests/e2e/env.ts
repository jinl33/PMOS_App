/**
 * Shared E2E environment (used by playwright.config.ts, global setup and specs).
 *
 * Secrets: values from .env.local are read programmatically and never logged.
 * Every value the E2E server needs is a throwaway defined here, so the run never
 * depends on (or exposes) the owner's real passcode, session secret or token.
 */
import fs from "node:fs";
import path from "node:path";

export const E2E_PORT = 3001;
export const BASE_URL = `http://localhost:${E2E_PORT}`;
export const E2E_DB_NAME = "pmos_tracker_e2e_test";
export const APP_TIMEZONE = "Asia/Seoul";

/** Throwaway credentials for the E2E server only. */
export const E2E_PASSCODE = "calm-e2e-passphrase-2026";
export const E2E_SESSION_SECRET = "7f3a9c2e5b8d1f4a6c0e9b2d5f8a1c4e7b0d3f6a9c2e5b8d1f4a7c0e3b6d9f2a";
export const E2E_SHORTCUT_TOKEN = "e2e-shortcut-bearer-token-5c1d9a7e3b2f4c6d8e0a";

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function readDotEnvLocal(): Record<string, string> {
  const file = path.join(PROJECT_ROOT, ".env.local");
  const out: Record<string, string> = {};
  if (!fs.existsSync(file)) return out;
  for (const rawLine of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).replace(/^export\s+/, "").trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

const dotEnvLocal = readDotEnvLocal();

/** DEFAULT_USER_ID from .env.local, passed identically to seed and server. */
export const DEFAULT_USER_ID: string | undefined = dotEnvLocal.DEFAULT_USER_ID || undefined;

/**
 * The local Postgres host/user/password from .env.local (or the documented
 * docker default), with the database name swapped for the dedicated E2E DB.
 * Throws (without echoing the URL) if the host is not local or the name is wrong.
 */
export function e2eDatabaseUrl(dbName: string = E2E_DB_NAME): string {
  const base =
    dotEnvLocal.DATABASE_URL || process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/pmos_tracker";
  const url = new URL(base);
  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw new Error("E2E refuses a non-local Postgres host (DATABASE_URL host is not localhost).");
  }
  url.pathname = `/${dbName}`;
  url.search = "";
  return url.toString();
}

export function assertSafeE2eDbName(name: string): void {
  if (!name.endsWith("_e2e_test")) {
    throw new Error(`E2E refuses database "${name}": the name must end with _e2e_test.`);
  }
}

/** Env for child processes (db:migrate, db:seed) and the E2E Next server. */
export function e2eServerEnv(): Record<string, string> {
  assertSafeE2eDbName(E2E_DB_NAME);
  const env: Record<string, string> = {
    DATABASE_URL: e2eDatabaseUrl(),
    DATABASE_SSL: "false",
    APP_ORIGIN: BASE_URL,
    APP_PASSCODE: E2E_PASSCODE,
    SESSION_SECRET: E2E_SESSION_SECRET,
    LLM_PROVIDER: "mock",
    GEMINI_API_KEY: "",
    APP_TIMEZONE,
    SHORTCUT_API_TOKEN: E2E_SHORTCUT_TOKEN,
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: "",
    VAPID_PRIVATE_KEY: "",
    NEXT_TELEMETRY_DISABLED: "1",
  };
  if (DEFAULT_USER_ID) env.DEFAULT_USER_ID = DEFAULT_USER_ID;
  return env;
}

/** Hide any postgres URL before printing child-process output. */
export function redact(text: string): string {
  return text.replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "postgresql://[redacted]");
}
