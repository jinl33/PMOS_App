/**
 * One `pg` Pool + Drizzle for the whole process. Local Docker Postgres and
 * Neon (SSL) share this code path; see resolvePgConfig().
 *
 * Nothing connects at import time. The pool is created on first use and cached
 * on globalThis so Next dev hot reloads do not leak connections.
 */
import pg from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { getDbEnv, type DatabaseSslMode } from "../lib/server/env";
import * as schema from "./schema";

/*
 * DATE (OID 1082) stays a "YYYY-MM-DD" string. pg's default parser builds a
 * local-midnight JS Date, which shifts the calendar day in non-UTC zones.
 * DATE[] (OID 1182) reuses the TEXT[] parser for the same reason.
 * Drizzle query results already bypass these parsers; this covers raw pool
 * queries. Registration is a global, idempotent side effect.
 */
type PgTypeId = typeof pg.types.builtins.DATE;
const DATE_ARRAY_OID = 1182 as PgTypeId;
const TEXT_ARRAY_OID = 1009 as PgTypeId;
pg.types.setTypeParser(pg.types.builtins.DATE, (value: string) => value);
pg.types.setTypeParser(DATE_ARRAY_OID, pg.types.getTypeParser(TEXT_ARRAY_OID, "text"));

/* ------------------------------------------------------------------ */
/* Connection config (pure; unit-tested)                               */
/* ------------------------------------------------------------------ */

/**
 * Query params removed from the URL. pg-connection-string would otherwise turn
 * them into an `ssl` value that overrides our explicit `ssl` option (e.g.,
 * `?ssl=0` silently disabling TLS), and it prints SSL alias deprecation warnings.
 */
const STRIPPED_SSL_PARAMS = ["ssl", "sslmode", "sslrootcert", "sslcert", "sslkey", "uselibpqcompat"] as const;
const SSL_REQUIRED_MODES = new Set(["require", "verify-ca", "verify-full"]);
const SSL_TRUE_VALUES = new Set(["true", "1"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const NEON_HOST_SUFFIX = ".neon.tech";
/** Returned by getDatabaseHost when the URL repeats `host=`; never local, never Neon. */
export const AMBIGUOUS_DATABASE_HOST = "ambiguous-host";

export interface ResolvedPgConfig {
  connectionString: string;
  ssl: false | { rejectUnauthorized: true };
  max: number;
  connectionTimeoutMillis: number;
  idleTimeoutMillis: number;
}

/** Last value of a query param (pg-connection-string lets later duplicates win). */
function lastParam(url: URL, name: string): string | null {
  return url.searchParams.getAll(name).at(-1) ?? null;
}

/** The host pg will actually dial: the last non-empty `host` query param wins over the URL host. */
function effectiveHostOf(url: URL): string {
  const host = lastParam(url, "host") || decodeURIComponent(url.hostname);
  return host.replace(/^\[(.*)\]$/, "$1").toLowerCase();
}

/** Host for safety decisions: a repeated `host=` param is ambiguous, so never treated as local. */
function hostOf(url: URL): string {
  if (url.searchParams.getAll("host").length > 1) return AMBIGUOUS_DATABASE_HOST;
  return effectiveHostOf(url);
}

/** Effective database host of a connection URL, or null if it is not a parseable URL. */
export function getDatabaseHost(databaseUrl: string): string | null {
  try {
    return hostOf(new URL(databaseUrl));
  } catch {
    return null;
  }
}

/** True only for localhost, 127.0.0.1, and ::1. */
export function isLocalDatabaseHost(host: string | null): boolean {
  return host !== null && LOCAL_HOSTS.has(host);
}

/**
 * Pool settings for a DATABASE_URL and DATABASE_SSL mode.
 * - "true" → SSL with certificate verification; "false" → no SSL.
 * - "auto" → SSL when the URL asks for sslmode=require|verify-ca|verify-full
 *   (or ssl=true|1), or the host is *.neon.tech; otherwise no SSL (e.g., local
 *   Docker). A URL can only turn SSL on in auto mode, never off.
 */
export function resolvePgConfig(databaseUrl: string, sslMode: DatabaseSslMode): ResolvedPgConfig {
  let connectionString = databaseUrl;
  let urlSslMode: string | null = null;
  let urlSsl: string | null = null;
  let host: string | null = null;
  try {
    const url = new URL(databaseUrl);
    urlSslMode = lastParam(url, "sslmode");
    urlSsl = lastParam(url, "ssl");
    host = effectiveHostOf(url);
    let stripped = false;
    for (const param of STRIPPED_SSL_PARAMS) {
      if (url.searchParams.has(param)) {
        url.searchParams.delete(param);
        stripped = true;
      }
    }
    if (stripped) connectionString = url.toString();
  } catch {
    // Not a WHATWG URL (e.g., a unix-socket path): pass through unchanged.
  }

  const isNeon = host !== null && host.endsWith(NEON_HOST_SUFFIX);
  const urlRequiresSsl =
    (urlSslMode !== null && SSL_REQUIRED_MODES.has(urlSslMode.toLowerCase())) ||
    (urlSsl !== null && SSL_TRUE_VALUES.has(urlSsl.toLowerCase()));
  const sslOn = sslMode === "true" || (sslMode === "auto" && (urlRequiresSsl || isNeon));

  return {
    connectionString,
    ssl: sslOn ? { rejectUnauthorized: true } : false,
    max: isNeon ? 5 : 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 10_000,
  };
}

/* ------------------------------------------------------------------ */
/* Pool + Drizzle singletons                                           */
/* ------------------------------------------------------------------ */

export type Db = NodePgDatabase<typeof schema>;
export type DbTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

const globalForDb = globalThis as typeof globalThis & { __pmosPgPool?: pg.Pool };
let dbInstance: { pool: pg.Pool; db: Db } | null = null;

/** The shared pool. Throws EnvError (no value echoed) if DATABASE_URL is missing. */
export function getPool(): pg.Pool {
  if (!globalForDb.__pmosPgPool) {
    const { DATABASE_URL, DATABASE_SSL } = getDbEnv();
    const pool = new pg.Pool(resolvePgConfig(DATABASE_URL, DATABASE_SSL));
    // An idle client can drop (e.g., Neon scale-to-zero). Log it; never crash the process.
    pool.on("error", (err) => console.error("[db] idle client error:", err.message));
    globalForDb.__pmosPgPool = pool;
  }
  return globalForDb.__pmosPgPool;
}

/** The shared Drizzle instance (typed with db/schema.ts). */
export function getDb(): Db {
  const pool = getPool();
  if (!dbInstance || dbInstance.pool !== pool) {
    dbInstance = { pool, db: drizzle({ client: pool, schema }) };
  }
  return dbInstance.db;
}

/** Runs `fn` in one transaction; rolls back if it throws. */
export function withTransaction<T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
  return getDb().transaction(fn);
}

/** Ends the pool (CLI scripts). A later getPool() creates a fresh one. */
export async function closePool(): Promise<void> {
  const pool = globalForDb.__pmosPgPool;
  globalForDb.__pmosPgPool = undefined;
  dbInstance = null;
  if (pool) await pool.end();
}

export { schema };
