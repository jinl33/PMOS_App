/**
 * Lazy, zod-validated environment access.
 *
 * - Nothing is read or validated at import time, so `next build` works
 *   without secrets. Validation happens on first use.
 * - Each accessor validates only the variables it needs, so `db:*` scripts do
 *   not require APP_PASSCODE and the proxy does not require DATABASE_URL.
 * - Results are memoized per section and re-validated only when one of that
 *   section's raw values changes (keeps `vi.stubEnv` and dev reloads honest).
 * - Error messages name the variable and the rule, never the value.
 */
import { z } from "zod";
import { isValidTimeZone } from "./clock";

export const DATABASE_SSL_MODES = ["auto", "true", "false"] as const;
export type DatabaseSslMode = (typeof DATABASE_SSL_MODES)[number];

/** SHORTCUT_API_TOKEN values shorter than this disable bearer auth. */
export const SHORTCUT_TOKEN_MIN_LENGTH = 32;
export const SESSION_SECRET_MIN_LENGTH = 32;
export const DEFAULT_APP_TIMEZONE = "Asia/Seoul";
/** The published .env.example value. Never a valid passcode (treated as misconfiguration). */
export const APP_PASSCODE_PLACEHOLDER = "change-me-at-least-8-chars";

export class EnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvError";
  }
}

/** Blank or whitespace-only values count as "not set". The value itself is never trimmed. */
const blankToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const field = {
  DATABASE_URL: z.preprocess(blankToUndefined, z.string()),
  DATABASE_SSL: z.preprocess(
    (v) => (typeof v === "string" ? blankToUndefined(v.trim().toLowerCase()) : v),
    z.enum(DATABASE_SSL_MODES).default("auto"),
  ),
  APP_PASSCODE: z.preprocess(
    blankToUndefined,
    z.string().min(1).refine((v) => v !== APP_PASSCODE_PLACEHOLDER, "must be changed from the .env.example placeholder"),
  ),
  SESSION_SECRET: z.preprocess(
    blankToUndefined,
    z.string().min(SESSION_SECRET_MIN_LENGTH, `must be at least ${SESSION_SECRET_MIN_LENGTH} characters`),
  ),
  // z.guid(), not z.uuid(): the documented default 00000000-…-000000000001 is not an RFC 9562 UUID.
  DEFAULT_USER_ID: z.preprocess(
    blankToUndefined,
    z.guid("must be a UUID").transform((v) => v.toLowerCase()),
  ),
  APP_TIMEZONE: z.preprocess(
    blankToUndefined,
    z.string().refine(isValidTimeZone, "must be a valid IANA time zone").default(DEFAULT_APP_TIMEZONE),
  ),
  SHORTCUT_API_TOKEN: z
    .preprocess(blankToUndefined, z.string().optional())
    .transform((v) => (v !== undefined && v.length >= SHORTCUT_TOKEN_MIN_LENGTH ? v : null)),
};

const EnvSchema = z.object(field);
const DbEnvSchema = z.object({ DATABASE_URL: field.DATABASE_URL, DATABASE_SSL: field.DATABASE_SSL });
const AppEnvSchema = z.object({ DEFAULT_USER_ID: field.DEFAULT_USER_ID, APP_TIMEZONE: field.APP_TIMEZONE });
/** APP_PASSCODE is part of the session key, so changing it invalidates every cookie. */
const SessionEnvSchema = z.object({
  SESSION_SECRET: field.SESSION_SECRET,
  APP_PASSCODE: field.APP_PASSCODE,
  DEFAULT_USER_ID: field.DEFAULT_USER_ID,
});
const ShortcutEnvSchema = z.object({
  SHORTCUT_API_TOKEN: field.SHORTCUT_API_TOKEN,
  DEFAULT_USER_ID: field.DEFAULT_USER_ID,
});
const LoginEnvSchema = z.object({ APP_PASSCODE: field.APP_PASSCODE });

export type Env = z.output<typeof EnvSchema>;
export type DbEnv = z.output<typeof DbEnvSchema>;
export type AppEnv = z.output<typeof AppEnvSchema>;
export type SessionEnv = z.output<typeof SessionEnvSchema>;
/** SHORTCUT_API_TOKEN is null when unset or shorter than 32 chars (bearer auth disabled). */
export type ShortcutEnv = z.output<typeof ShortcutEnvSchema>;
export type LoginEnv = z.output<typeof LoginEnvSchema>;

const cache = new Map<string, { raw: ReadonlyArray<string | undefined>; value: unknown }>();

function load<S extends z.ZodObject>(section: string, schema: S): z.output<S> {
  const keys = Object.keys(schema.shape);
  const raw = keys.map((key) => process.env[key]);
  const hit = cache.get(section);
  if (hit && hit.raw.length === raw.length && hit.raw.every((v, i) => v === raw[i])) {
    return hit.value as z.output<S>;
  }
  const input = Object.fromEntries(keys.map((key, i) => [key, raw[i]]));
  const result = schema.safeParse(input);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const key = String(issue.path[0] ?? "env");
      const missing = blankToUndefined(input[key]) === undefined;
      return `${key} ${missing ? "is required" : issue.message}`;
    });
    throw new EnvError(`Invalid environment configuration: ${problems.join("; ")}`);
  }
  cache.set(section, { raw, value: result.data });
  return result.data;
}

/** Every variable. Use the narrower accessors below where possible. */
export function getEnv(): Env {
  return load("all", EnvSchema);
}

/** DATABASE_URL + DATABASE_SSL (db scripts, db/index.ts). */
export function getDbEnv(): DbEnv {
  return load("db", DbEnvSchema);
}

/** DEFAULT_USER_ID + APP_TIMEZONE (seed, server-side "today"). */
export function getAppEnv(): AppEnv {
  return load("app", AppEnvSchema);
}

/** SESSION_SECRET + APP_PASSCODE + DEFAULT_USER_ID (cookie signing and verification). */
export function getSessionEnv(): SessionEnv {
  return load("session", SessionEnvSchema);
}

/** SHORTCUT_API_TOKEN (nullable) + DEFAULT_USER_ID (bearer auth). */
export function getShortcutEnv(): ShortcutEnv {
  return load("shortcut", ShortcutEnvSchema);
}

/** APP_PASSCODE (login only). */
export function getLoginEnv(): LoginEnv {
  return load("login", LoginEnvSchema);
}
