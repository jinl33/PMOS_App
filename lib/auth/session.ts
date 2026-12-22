/**
 * Single-user session + Apple Shortcuts bearer auth (SPEC §2, §6).
 *
 * Web Crypto only (globalThis.crypto.subtle), so this runs unchanged in route
 * handlers, proxy.ts, and Vitest. No Next.js imports.
 *
 * Token format: base64url(JSON {v:1, uid, iat, exp}) + "." + base64url(HMAC-SHA256(SESSION_SECRET, payloadPart))
 * with iat/exp in Unix seconds and a 30-day lifetime.
 */
import { z } from "zod";
import type { ApiError } from "../domain/types";
import { getOriginEnv, getSessionEnv, getShortcutEnv } from "../server/env";

/** Session cookie name outside production (plain http dev server, Vitest). */
export const DEV_SESSION_COOKIE_NAME = "pmos_session";
/**
 * Production session cookie name. The `__Host-` prefix makes browsers accept it
 * only with Secure, Path=/ and no Domain attribute (see sessionCookieOptions).
 */
export const PROD_SESSION_COOKIE_NAME = "__Host-pmos_session";

const isProduction = () => process.env.NODE_ENV === "production";

/**
 * The session cookie name for this process: `__Host-pmos_session` when
 * NODE_ENV is "production", otherwise `pmos_session`. Every reader and writer
 * (login, logout, requireUser/getCurrentUserId, proxy.ts, requirePageUser) uses it.
 */
export function sessionCookieName(): string {
  return isProduction() ? PROD_SESSION_COOKIE_NAME : DEV_SESSION_COOKIE_NAME;
}
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 2592000
/** Tolerated clock skew for a token's iat. */
const IAT_SKEW_SECONDS = 300;
/** Upper bound on a cookie value we will even try to parse. */
const MAX_TOKEN_LENGTH = 1024;
const HMAC_SHA256_BYTES = 32;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/* ------------------------------------------------------------------ */
/* base64url                                                           */
/* ------------------------------------------------------------------ */

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Strict decode: rejects bad alphabet, bad length, and non-canonical encodings. */
function base64UrlToBytes(text: string): Uint8Array<ArrayBuffer> | null {
  if (text.length === 0 || text.length % 4 === 1 || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  // Unused trailing bits must be zero, so one token has exactly one encoding.
  return bytesToBase64Url(bytes) === text ? bytes : null;
}

/* ------------------------------------------------------------------ */
/* Keys                                                                */
/* ------------------------------------------------------------------ */

let sessionKeyCache: { secret: string; passcode: string; key: Promise<CryptoKey> } | null = null;

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(text)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * HMAC key material = SESSION_SECRET + "\u0000" + hex(sha256(APP_PASSCODE)).
 * Rotating either value invalidates every existing session cookie.
 */
async function importSessionKey(secret: string, passcode: string): Promise<CryptoKey> {
  const material = `${secret}\u0000${await sha256Hex(passcode)}`;
  return globalThis.crypto.subtle.importKey("raw", encoder.encode(material), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

function sessionKey(): Promise<CryptoKey> {
  const { SESSION_SECRET, APP_PASSCODE } = getSessionEnv();
  if (!sessionKeyCache || sessionKeyCache.secret !== SESSION_SECRET || sessionKeyCache.passcode !== APP_PASSCODE) {
    const key = importSessionKey(SESSION_SECRET, APP_PASSCODE);
    sessionKeyCache = { secret: SESSION_SECRET, passcode: APP_PASSCODE, key };
    // Do not cache a failed import.
    key.catch(() => {
      if (sessionKeyCache?.key === key) sessionKeyCache = null;
    });
  }
  return sessionKeyCache.key;
}

let compareKey: Promise<CryptoKey> | null = null;

/** Random per-process HMAC key used only to blind inputs to constantTimeEqual. */
function constantTimeKey(): Promise<CryptoKey> {
  compareKey ??= globalThis.crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return compareKey;
}

/* ------------------------------------------------------------------ */
/* Constant-time compare                                               */
/* ------------------------------------------------------------------ */

/**
 * Timing-safe string equality. Both inputs are HMAC'd with a random
 * per-process key and the fixed-size digests are XOR-accumulated, so timing
 * depends on neither the input lengths nor the position of the first mismatch.
 */
export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const key = await constantTimeKey();
  const [digestA, digestB] = await Promise.all([
    globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(a)),
    globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(b)),
  ]);
  const x = new Uint8Array(digestA);
  const y = new Uint8Array(digestB);
  let diff = x.length ^ y.length;
  for (let i = 0; i < HMAC_SHA256_BYTES; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/* ------------------------------------------------------------------ */
/* Session tokens                                                      */
/* ------------------------------------------------------------------ */

const PayloadSchema = z.strictObject({
  v: z.literal(1),
  uid: z.guid(),
  iat: z.int().nonnegative(),
  exp: z.int().positive(),
});

/** Signed session token for `userId`, valid for 30 days from `nowMs`. */
export async function createSessionToken(userId: string, nowMs: number = Date.now()): Promise<string> {
  if (!z.guid().safeParse(userId).success) throw new Error("createSessionToken: userId must be a UUID");
  const iat = Math.floor(nowMs / 1000);
  const payload = { v: 1, uid: userId.toLowerCase(), iat, exp: iat + SESSION_MAX_AGE_SECONDS };
  const payloadPart = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const signature = await globalThis.crypto.subtle.sign("HMAC", await sessionKey(), encoder.encode(payloadPart));
  return `${payloadPart}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

/**
 * `{ userId }` for a valid token, else null. The signature check uses
 * crypto.subtle.verify (constant-time). Rejects: malformed input, bad
 * signature, wrong version, expired or future-dated, non-UUID uid, and any uid
 * other than DEFAULT_USER_ID. Throws EnvError if SESSION_SECRET or APP_PASSCODE is misconfigured.
 */
export async function verifySessionToken(
  token: string,
  nowMs: number = Date.now(),
): Promise<{ userId: string } | null> {
  const { DEFAULT_USER_ID } = getSessionEnv();
  const key = await sessionKey();
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return null;

  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadPart, signaturePart] = parts;
  const signature = base64UrlToBytes(signaturePart);
  if (!signature || signature.length !== HMAC_SHA256_BYTES) return null;
  const payloadBytes = base64UrlToBytes(payloadPart);
  if (!payloadBytes) return null;

  const valid = await globalThis.crypto.subtle.verify("HMAC", key, signature, encoder.encode(payloadPart));
  if (!valid) return null;

  let json: unknown;
  try {
    json = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return null;
  }
  const parsed = PayloadSchema.safeParse(json);
  if (!parsed.success) return null;
  const { uid, iat, exp } = parsed.data;
  const nowSeconds = Math.floor(nowMs / 1000);
  if (exp <= nowSeconds || iat > nowSeconds + IAT_SKEW_SECONDS || exp <= iat) return null;
  if (uid.toLowerCase() !== DEFAULT_USER_ID) return null;
  return { userId: DEFAULT_USER_ID };
}

/**
 * Attributes for the session cookie (pass to NextResponse.cookies.set with
 * sessionCookieName()). Never sets Domain; Path is always "/"; Secure in
 * production, as the `__Host-` prefix requires.
 */
export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isProduction(),
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  };
}

/* ------------------------------------------------------------------ */
/* Request helpers                                                     */
/* ------------------------------------------------------------------ */

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * The signed-in user from the session cookie, or null (SPEC contract name).
 * Cookie only; bearer tokens are handled by requireUser().
 */
export async function getCurrentUserId(request: Request): Promise<string | null> {
  const token = readCookie(request, sessionCookieName());
  if (!token) return null;
  const session = await verifySessionToken(token);
  return session?.userId ?? null;
}

const DATE_SEGMENT_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The ONLY routes where the Shortcut bearer token is honored:
 * PUT /api/logs/:date (segment shaped YYYY-MM-DD after decoding),
 * POST /api/parse-note, POST /api/logs/quick.
 */
export function isBearerAllowedRoute(method: string, pathname: string): boolean {
  if (method === "POST") return pathname === "/api/parse-note" || pathname === "/api/logs/quick";
  if (method === "PUT") {
    const match = /^\/api\/logs\/([^/]+)$/.exec(pathname);
    if (!match) return false;
    let segment: string;
    try {
      segment = decodeURIComponent(match[1]);
    } catch {
      return false;
    }
    return DATE_SEGMENT_RE.test(segment);
  }
  return false;
}

const BEARER_PREFIX = "Bearer ";

/**
 * True only when SHORTCUT_API_TOKEN is set (>= 32 chars) and the
 * Authorization header is exactly `Bearer <token>` (constant-time compare).
 */
export async function verifyBearer(request: Request): Promise<boolean> {
  const { SHORTCUT_API_TOKEN } = getShortcutEnv();
  if (!SHORTCUT_API_TOKEN) return false;
  const header = request.headers.get("authorization");
  if (!header || !header.startsWith(BEARER_PREFIX)) return false;
  return constantTimeEqual(header.slice(BEARER_PREFIX.length), SHORTCUT_API_TOKEN);
}

/** 401 ApiError JSON. Shared by proxy.ts and route handlers. */
export function unauthorizedResponse(message = "Authentication required"): Response {
  const body: ApiError = { error: { code: "unauthorized", message } };
  return Response.json(body, { status: 401, headers: { "Cache-Control": "no-store" } });
}

/** 403 ApiError JSON (e.g., a cookie-authenticated write that fails the same-origin check). */
export function forbiddenResponse(message = "Cross-site request blocked"): Response {
  const body: ApiError = { error: { code: "forbidden", message } };
  return Response.json(body, { status: 403, headers: { "Cache-Control": "no-store" } });
}

/* ------------------------------------------------------------------ */
/* CSRF same-origin check (SPEC §6)                                    */
/* ------------------------------------------------------------------ */

/**
 * Methods exempt from the same-origin check. Everything else (POST, PUT,
 * PATCH, DELETE, and any unusual method) is treated as a state-changing write.
 */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** host[:port] as sent in a Host header: a DNS-ish name or IPv4, or a bracketed IPv6 literal. */
const HOST_HEADER_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

/** True for methods that must pass the same-origin check when cookie-authenticated. */
export function isCsrfCheckedMethod(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

/** An http(s) URL from an Origin/Referer value; null for "null", opaque, or unparsable values. */
function parseHttpUrl(value: string): URL | null {
  if (value === "" || value === "null") return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** Host header → normalized host[:port] (lowercase, default port for `protocol` dropped), or null. */
function normalizeHostHeader(host: string | null, protocol: string): string | null {
  if (!host || !HOST_HEADER_RE.test(host)) return null;
  try {
    return new URL(`${protocol}//${host}`).host;
  } catch {
    return null;
  }
}

/**
 * SPEC §6 CSRF rule for cookie-authenticated writes. The request must carry an
 * Origin header, or (only when Origin is absent) a Referer, whose origin:
 * - equals APP_ORIGIN when that is configured, otherwise
 * - has a host[:port] equal to the request's Host header (case-insensitive,
 *   default ports normalized).
 * `Origin: null`, unparsable or non-http(s) values, and a missing Host → false.
 */
export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  const source = origin !== null ? origin : request.headers.get("referer");
  if (source === null) return false;
  const url = parseHttpUrl(source);
  if (!url) return false;

  const { APP_ORIGIN } = getOriginEnv();
  if (APP_ORIGIN !== null) return url.origin === APP_ORIGIN;

  const host = normalizeHostHeader(request.headers.get("host"), url.protocol);
  return host !== null && url.host === host;
}

export type RequireUserResult =
  | { ok: true; userId: string; via: "cookie" | "bearer" }
  | { ok: false; response: Response };

async function bearerUser(request: Request, allowBearer: boolean | undefined): Promise<string | null> {
  if (!allowBearer || !isBearerAllowedRoute(request.method, new URL(request.url).pathname)) return null;
  return (await verifyBearer(request)) ? getShortcutEnv().DEFAULT_USER_ID : null;
}

/**
 * Route-handler auth gate (defense in depth behind proxy.ts).
 * - Cookie first. A cookie-authenticated write (any method except GET/HEAD/
 *   OPTIONS) must also pass isSameOriginRequest(); otherwise 403 forbidden.
 * - The bearer token is honored only when `allowBearer` is true AND the request
 *   matches isBearerAllowedRoute(); it resolves to DEFAULT_USER_ID and is exempt
 *   from the same-origin check (iOS Shortcuts send no Origin). A request whose
 *   cookie fails the same-origin check but that also carries a valid bearer on
 *   an allowlisted route is authenticated by the bearer.
 * - Neither → 401.
 */
export async function requireUser(
  request: Request,
  options: { allowBearer?: boolean } = {},
): Promise<RequireUserResult> {
  const userId = await getCurrentUserId(request);
  if (userId) {
    if (!isCsrfCheckedMethod(request.method) || isSameOriginRequest(request)) {
      return { ok: true, userId, via: "cookie" };
    }
    const viaBearer = await bearerUser(request, options.allowBearer);
    if (viaBearer) return { ok: true, userId: viaBearer, via: "bearer" };
    return { ok: false, response: forbiddenResponse() };
  }

  const viaBearer = await bearerUser(request, options.allowBearer);
  if (viaBearer) return { ok: true, userId: viaBearer, via: "bearer" };
  return { ok: false, response: unauthorizedResponse() };
}
