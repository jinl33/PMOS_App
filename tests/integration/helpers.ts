/**
 * Shared fixtures for route integration tests (real `pmos_tracker_test` DB).
 *
 * - resetDb(): truncates the 4 app tables (never schema_migrations).
 * - cookieRequest(): a signed session cookie plus a same-origin Origin + Host,
 *   as a browser fetch from the app would send.
 * - bearerRequest(): the Shortcut bearer token (integration env), no Origin.
 * - Route handlers are called directly; dynamic params go through ctx().
 */
import { NextRequest } from "next/server";
import { expect, vi } from "vitest";
import { getPool } from "@/db";
import { buildScenario, type ScenarioName } from "@/db/scenarios";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import type { IsoDate } from "@/lib/domain/types";

export const BASE_URL = "http://localhost:3000";
export const HOST = "localhost:3000";
/** DEFAULT_USER_ID from the Vitest config: the only user a cookie or bearer can resolve to. */
export const USER = (process.env.DEFAULT_USER_ID ?? "").toLowerCase();
/** Some other tenant's rows, inserted directly: must never leak into USER's responses. */
export const OTHER_USER = "22222222-2222-4222-8222-222222222222";
export const SHORTCUT_TOKEN = process.env.SHORTCUT_API_TOKEN ?? "";

/** Makes every test independent of a developer's shell env (APP_ORIGIN unset → Host comparison). */
export function stubIntegrationEnv(): void {
  vi.stubEnv("APP_ORIGIN", "");
}

export async function resetDb(): Promise<void> {
  await getPool().query("TRUNCATE regimens, daily_logs, generated_briefs, push_subscriptions");
}

export interface RequestOptions {
  method?: string;
  /** JSON-serialized into the body with Content-Type: application/json. */
  json?: unknown;
  /** Raw body (sets no Content-Type unless contentType is given). */
  body?: string;
  contentType?: string;
  /** Extra headers; `origin: null` / `host: null` remove the defaults. */
  headers?: Record<string, string | null>;
}

function buildRequest(path: string, base: Record<string, string>, opts: RequestOptions): NextRequest {
  const headers = new Headers(base);
  let body = opts.body;
  if (opts.json !== undefined) {
    body = JSON.stringify(opts.json);
    headers.set("content-type", "application/json");
  }
  if (opts.contentType) headers.set("content-type", opts.contentType);
  for (const [key, value] of Object.entries(opts.headers ?? {})) {
    if (value === null) headers.delete(key);
    else headers.set(key, value);
  }
  return new NextRequest(`${BASE_URL}${path}`, { method: opts.method ?? "GET", headers, body });
}

let cachedCookie: { userId: string; value: string } | null = null;

export async function sessionCookie(): Promise<string> {
  if (!cachedCookie || cachedCookie.userId !== USER) {
    cachedCookie = { userId: USER, value: `${SESSION_COOKIE_NAME}=${await createSessionToken(USER)}` };
  }
  return cachedCookie.value;
}

/** Cookie-authenticated, same-origin request (Origin + Host match). */
export async function cookieRequest(path: string, opts: RequestOptions = {}): Promise<NextRequest> {
  return buildRequest(path, { cookie: await sessionCookie(), origin: BASE_URL, host: HOST }, opts);
}

/** Shortcut bearer request: no cookie, no Origin (iOS Shortcuts send none). */
export function bearerRequest(path: string, opts: RequestOptions = {}): NextRequest {
  return buildRequest(path, { authorization: `Bearer ${SHORTCUT_TOKEN}`, host: HOST }, opts);
}

/** No credentials at all. */
export function anonRequest(path: string, opts: RequestOptions = {}): NextRequest {
  return buildRequest(path, { origin: BASE_URL, host: HOST }, opts);
}

/** Route-handler context for dynamic segments (params is a Promise in Next 16). */
export function ctx<T>(params: T): { params: Promise<T> } {
  return { params: Promise.resolve(params) };
}

export async function expectApiError(res: Response, status: number, code: string): Promise<void> {
  expect(res.status).toBe(status);
  expect(res.headers.get("cache-control")).toBe("no-store");
  await expect(res.json()).resolves.toEqual({ error: { code, message: expect.any(String) } });
}

/* ------------------------------------------------------------------ */
/* Direct inserts (bypass the API, e.g. for another user's rows)      */
/* ------------------------------------------------------------------ */

export interface InsertRegimen {
  type?: "han_yak" | "western_med" | "supplement" | "acupuncture";
  label?: string;
  clinicName?: string | null;
  focusTags?: string[] | null;
  startedAt: IsoDate;
  endedAt?: IsoDate | null;
  isBaselinePillStop?: boolean | null;
  notes?: string | null;
}

export async function insertRegimen(userId: string, r: InsertRegimen): Promise<string> {
  const { rows } = await getPool().query<{ id: string }>(
    `INSERT INTO regimens (user_id, type, label, clinic_name, focus_tags, started_at, ended_at, is_baseline_pill_stop, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [
      userId,
      r.type ?? "han_yak",
      r.label ?? "Regimen",
      r.clinicName ?? null,
      r.focusTags === undefined ? [] : r.focusTags,
      r.startedAt,
      r.endedAt ?? null,
      r.isBaselinePillStop === undefined ? false : r.isBaselinePillStop,
      r.notes ?? null,
    ],
  );
  return rows[0].id;
}

export interface InsertLog {
  hanYakDoses?: number | null;
  cycleSignal?: string;
  energyLevel?: number | null;
  bodySignals?: Record<string, unknown>;
  supplementsTaken?: string[];
  rawNote?: string | null;
  llmParsedJson?: unknown;
  /** Explicit updated_at (e.g., an old timestamp so a later write visibly advances it). */
  updatedAt?: string;
}

export async function insertLog(userId: string, logDate: IsoDate, l: InsertLog = {}): Promise<void> {
  await getPool().query(
    `INSERT INTO daily_logs (user_id, log_date, han_yak_doses, cycle_signal, energy_level, body_signals,
                             supplements_taken, raw_note, llm_parsed_json, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9::jsonb, COALESCE($10::timestamptz, now()))`,
    [
      userId,
      logDate,
      l.hanYakDoses ?? null,
      l.cycleSignal ?? "none",
      l.energyLevel ?? null,
      JSON.stringify(l.bodySignals ?? {}),
      l.supplementsTaken ?? [],
      l.rawNote ?? null,
      l.llmParsedJson === undefined ? null : JSON.stringify(l.llmParsedJson),
      l.updatedAt ?? null,
    ],
  );
}

export async function insertBrief(userId: string, computedStats: unknown, dateFrom: IsoDate, dateTo: IsoDate) {
  await getPool().query(
    `INSERT INTO generated_briefs (user_id, brief_type, language, date_from, date_to, computed_stats, content_md, model_used)
     VALUES ($1, 'weekly_reflection', 'en', $2, $3, $4::jsonb, 'A calm week.', 'mock')`,
    [userId, dateFrom, dateTo, JSON.stringify(computedStats)],
  );
}

/** Seeds a db/scenarios.ts scenario (e.g., transition-60) for `userId` relative to `today`. */
export async function seedScenario(userId: string, name: ScenarioName, today: IsoDate) {
  const scenario = buildScenario(name, today);
  for (const r of scenario.regimens) await insertRegimen(userId, r);
  for (const log of scenario.logs) {
    await insertLog(userId, log.logDate, {
      hanYakDoses: log.hanYakDoses,
      cycleSignal: log.cycleSignal,
      energyLevel: log.energyLevel,
      bodySignals: log.bodySignals,
      supplementsTaken: log.supplementsTaken,
      rawNote: log.rawNote,
    });
  }
  return scenario;
}

export type AppTable = "regimens" | "daily_logs" | "generated_briefs" | "push_subscriptions";

export async function rowCount(table: AppTable, userId: string): Promise<number> {
  const { rows } = await getPool().query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE user_id = $1`, [
    userId,
  ]);
  return rows[0].n;
}
