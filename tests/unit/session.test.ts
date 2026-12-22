import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  constantTimeEqual,
  createSessionToken,
  DEV_SESSION_COOKIE_NAME,
  forbiddenResponse,
  getCurrentUserId,
  isBearerAllowedRoute,
  isCsrfCheckedMethod,
  isSameOriginRequest,
  PROD_SESSION_COOKIE_NAME,
  requireUser,
  SESSION_MAX_AGE_SECONDS,
  sessionCookieName,
  sessionCookieOptions,
  verifyBearer,
  verifySessionToken,
} from "@/lib/auth/session";

const SECRET_A = "a".repeat(64);
const SECRET_B = "b".repeat(64);
const USER = "00000000-0000-0000-0000-000000000001";
const OTHER_USER = "11111111-1111-4111-8111-111111111111";
const SHORTCUT_TOKEN = "s".repeat(48);
const PASSCODE_A = "correct horse battery staple";
const PASSCODE_B = "a different passphrase";
const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const DAY_MS = 86_400_000;

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  );

/** Independent re-implementation of the key derivation: SESSION_SECRET + "\u0000" + hex(sha256(APP_PASSCODE)). */
async function sessionKeyFor(secret: string, passcode: string): Promise<CryptoKey> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(passcode)));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  return crypto.subtle.importKey("raw", enc.encode(`${secret}\u0000${hex}`), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
}

/** Signs an arbitrary payload exactly like the server does, to forge "validly signed" bad payloads. */
async function signRaw(payload: unknown, secret = SECRET_A, passcode = PASSCODE_A): Promise<string> {
  const payloadPart = b64url(enc.encode(JSON.stringify(payload)));
  const key = await sessionKeyFor(secret, passcode);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payloadPart)));
  return `${payloadPart}.${b64url(sig)}`;
}

const iat = Math.floor(NOW / 1000);
const validPayload = { v: 1, uid: USER, iat, exp: iat + SESSION_MAX_AGE_SECONDS };

function request(
  path: string,
  init: { method?: string; cookie?: string; authorization?: string; headers?: Record<string, string> } = {},
): Request {
  const headers = new Headers(init.headers);
  if (init.cookie !== undefined) headers.set("cookie", init.cookie);
  if (init.authorization !== undefined) headers.set("authorization", init.authorization);
  return new Request(`http://localhost:3000${path}`, { method: init.method ?? "GET", headers });
}

/** Origin + Host of a same-origin browser request to http://localhost:3000. */
const SAME_ORIGIN = { origin: "http://localhost:3000", host: "localhost:3000" };

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", SECRET_A);
  vi.stubEnv("APP_PASSCODE", PASSCODE_A);
  vi.stubEnv("DEFAULT_USER_ID", USER);
  vi.stubEnv("SHORTCUT_API_TOKEN", SHORTCUT_TOKEN);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("session tokens", () => {
  it("round-trips a freshly created token", async () => {
    const token = await createSessionToken(USER, NOW);
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    await expect(verifySessionToken(token, NOW)).resolves.toEqual({ userId: USER });
    await expect(verifySessionToken(token, NOW + 29 * DAY_MS)).resolves.toEqual({ userId: USER });
  });

  it("encodes v:1, uid, iat, exp with a 30-day lifetime", async () => {
    const token = await createSessionToken(USER, NOW);
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(token.split(".")[0])));
    expect(payload).toEqual(validPayload);
  });

  it("matches an independently computed HMAC-SHA256 signature (secret + passcode hash key)", async () => {
    await expect(createSessionToken(USER, NOW)).resolves.toBe(await signRaw(validPayload));
    // A key from SESSION_SECRET alone (the old derivation) does not verify.
    const payloadPart = b64url(enc.encode(JSON.stringify(validPayload)));
    const secretOnly = await crypto.subtle.importKey("raw", enc.encode(SECRET_A), { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
    ]);
    const sig = b64url(new Uint8Array(await crypto.subtle.sign("HMAC", secretOnly, enc.encode(payloadPart))));
    await expect(verifySessionToken(`${payloadPart}.${sig}`, NOW)).resolves.toBeNull();
  });

  it("invalidates every token when APP_PASSCODE changes", async () => {
    const token = await createSessionToken(USER, NOW);
    vi.stubEnv("APP_PASSCODE", PASSCODE_B);
    await expect(verifySessionToken(token, NOW)).resolves.toBeNull();
    await expect(verifySessionToken(await signRaw(validPayload, SECRET_A, PASSCODE_A), NOW)).resolves.toBeNull();
    const tokenB = await createSessionToken(USER, NOW);
    await expect(verifySessionToken(tokenB, NOW)).resolves.toEqual({ userId: USER });

    vi.stubEnv("APP_PASSCODE", PASSCODE_A);
    await expect(verifySessionToken(token, NOW)).resolves.toEqual({ userId: USER });
    await expect(verifySessionToken(tokenB, NOW)).resolves.toBeNull();
  });

  it("rejects a tampered payload", async () => {
    const token = await createSessionToken(USER, NOW);
    const [, sig] = token.split(".");
    const forgedPayload = b64url(enc.encode(JSON.stringify({ ...validPayload, exp: validPayload.exp + 999_999 })));
    await expect(verifySessionToken(`${forgedPayload}.${sig}`, NOW)).resolves.toBeNull();

    const [payloadPart] = token.split(".");
    const flipped = (payloadPart[0] === "e" ? "f" : "e") + payloadPart.slice(1);
    await expect(verifySessionToken(`${flipped}.${sig}`, NOW)).resolves.toBeNull();
  });

  it("rejects a tampered signature", async () => {
    const token = await createSessionToken(USER, NOW);
    const [payloadPart, sig] = token.split(".");
    const flippedFirst = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    await expect(verifySessionToken(`${payloadPart}.${flippedFirst}`, NOW)).resolves.toBeNull();
    await expect(verifySessionToken(`${payloadPart}.${sig.slice(0, -2)}`, NOW)).resolves.toBeNull();
    await expect(verifySessionToken(`${payloadPart}.${sig}AA`, NOW)).resolves.toBeNull();
    // Same bytes, non-canonical last character (unused low bits set) is still rejected.
    const lastIdx = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".indexOf(sig.at(-1)!);
    const alias = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[lastIdx ^ 1];
    await expect(verifySessionToken(`${payloadPart}.${sig.slice(0, -1)}${alias}`, NOW)).resolves.toBeNull();
  });

  it("rejects a token signed with a different secret", async () => {
    const token = await createSessionToken(USER, NOW);
    vi.stubEnv("SESSION_SECRET", SECRET_B);
    await expect(verifySessionToken(token, NOW)).resolves.toBeNull();
    await expect(verifySessionToken(await signRaw(validPayload, SECRET_A), NOW)).resolves.toBeNull();
  });

  it("rejects an expired token and a future-dated one", async () => {
    const token = await createSessionToken(USER, NOW);
    const expiry = NOW + SESSION_MAX_AGE_SECONDS * 1000;
    await expect(verifySessionToken(token, expiry - 1000)).resolves.toEqual({ userId: USER });
    await expect(verifySessionToken(token, expiry)).resolves.toBeNull();
    await expect(verifySessionToken(token, expiry + DAY_MS)).resolves.toBeNull();

    const fromTheFuture = await createSessionToken(USER, NOW + 60 * 60 * 1000);
    await expect(verifySessionToken(fromTheFuture, NOW)).resolves.toBeNull();
  });

  it.each([
    "",
    "abc",
    ".",
    "a.",
    ".b",
    "a.b.c",
    "!!!.???",
    "eyJ2IjoxfQ.%%%",
    "x".repeat(5000),
  ])("rejects malformed token %#", async (bad) => {
    await expect(verifySessionToken(bad, NOW)).resolves.toBeNull();
  });

  it("rejects extra separators or whitespace around a valid token", async () => {
    const token = await createSessionToken(USER, NOW);
    await expect(verifySessionToken(`${token}.`, NOW)).resolves.toBeNull();
    await expect(verifySessionToken(` ${token}`, NOW)).resolves.toBeNull();
    await expect(verifySessionToken(`${token} `, NOW)).resolves.toBeNull();
  });

  it("rejects validly signed payloads with the wrong shape", async () => {
    const cases: unknown[] = [
      { ...validPayload, v: 2 },
      { ...validPayload, v: "1" },
      { ...validPayload, uid: "admin" },
      { ...validPayload, uid: 42 },
      { ...validPayload, exp: undefined },
      { ...validPayload, iat: 1.5 },
      { ...validPayload, admin: true },
      ["not", "an", "object"],
      "string",
    ];
    for (const payload of cases) {
      await expect(verifySessionToken(await signRaw(payload), NOW)).resolves.toBeNull();
    }
    // Not JSON at all, but validly signed.
    const notJsonPart = b64url(enc.encode("not-json"));
    const key = await crypto.subtle.importKey("raw", enc.encode(SECRET_A), { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
    ]);
    const sig = b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(notJsonPart))));
    await expect(verifySessionToken(`${notJsonPart}.${sig}`, NOW)).resolves.toBeNull();
  });

  it("rejects a uid other than DEFAULT_USER_ID", async () => {
    await expect(verifySessionToken(await createSessionToken(OTHER_USER, NOW), NOW)).resolves.toBeNull();

    const token = await createSessionToken(USER, NOW);
    vi.stubEnv("DEFAULT_USER_ID", OTHER_USER);
    await expect(verifySessionToken(token, NOW)).resolves.toBeNull();
  });

  it("accepts DEFAULT_USER_ID case-insensitively", async () => {
    vi.stubEnv("DEFAULT_USER_ID", "ABCDEF00-0000-4000-8000-00000000000A");
    const token = await createSessionToken("abcdef00-0000-4000-8000-00000000000a", NOW);
    await expect(verifySessionToken(token, NOW)).resolves.toEqual({
      userId: "abcdef00-0000-4000-8000-00000000000a",
    });
  });

  it("refuses to mint a token for a non-UUID user id", async () => {
    await expect(createSessionToken("admin", NOW)).rejects.toThrow();
  });

  it("throws (fails closed) when APP_PASSCODE is missing or the published placeholder", async () => {
    vi.stubEnv("APP_PASSCODE", undefined);
    await expect(verifySessionToken("a.b", NOW)).rejects.toThrow(/APP_PASSCODE is required/);
    await expect(createSessionToken(USER, NOW)).rejects.toThrow(/APP_PASSCODE/);
    vi.stubEnv("APP_PASSCODE", "change-me-at-least-8-chars");
    await expect(verifySessionToken("a.b", NOW)).rejects.toThrow(/APP_PASSCODE must be changed/);
    await expect(verifySessionToken("a.b", NOW)).rejects.not.toThrow(/change-me-at-least-8-chars/);
  });

  it("throws (fails closed) when SESSION_SECRET is too short", async () => {
    vi.stubEnv("SESSION_SECRET", "tiny-secret-value");
    await expect(verifySessionToken("a.b", NOW)).rejects.toThrow(/SESSION_SECRET/);
    // The error names the variable, never its value.
    await expect(verifySessionToken("a.b", NOW)).rejects.not.toThrow(/tiny-secret-value/);
  });
});

describe("sessionCookieOptions", () => {
  it("is HttpOnly, SameSite=Lax, Path=/, 30 days, not Secure outside production", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(sessionCookieOptions()).toEqual({
      httpOnly: true,
      sameSite: "lax",
      secure: false,
      path: "/",
      maxAge: 2_592_000,
    });
  });

  it("is Secure in production, with Path=/ and no Domain (the __Host- prefix rules)", () => {
    vi.stubEnv("NODE_ENV", "production");
    const options = sessionCookieOptions();
    expect(options.secure).toBe(true);
    expect(options.path).toBe("/");
    expect(options).not.toHaveProperty("domain");
  });
});

describe("sessionCookieName (M4: __Host- prefix in production)", () => {
  it.each([
    ["production", "__Host-pmos_session"],
    ["development", "pmos_session"],
    ["test", "pmos_session"],
  ])("NODE_ENV=%s → %s", (mode, name) => {
    vi.stubEnv("NODE_ENV", mode);
    expect(sessionCookieName()).toBe(name);
  });

  it("exports both names as constants", () => {
    expect(PROD_SESSION_COOKIE_NAME).toBe("__Host-pmos_session");
    expect(DEV_SESSION_COOKIE_NAME).toBe("pmos_session");
  });

  it("production reads ONLY __Host-pmos_session; the plain name is ignored", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const token = await createSessionToken(USER);
    await expect(getCurrentUserId(request("/api/today", { cookie: `__Host-pmos_session=${token}` }))).resolves.toBe(USER);
    await expect(getCurrentUserId(request("/api/today", { cookie: `pmos_session=${token}` }))).resolves.toBeNull();
    const viaRequire = await requireUser(request("/api/today", { cookie: `pmos_session=${token}` }));
    expect(viaRequire.ok).toBe(false);
  });

  it("outside production reads ONLY pmos_session; __Host-pmos_session is ignored", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const token = await createSessionToken(USER);
    await expect(getCurrentUserId(request("/api/today", { cookie: `pmos_session=${token}` }))).resolves.toBe(USER);
    await expect(getCurrentUserId(request("/api/today", { cookie: `__Host-pmos_session=${token}` }))).resolves.toBeNull();
  });
});

describe("constantTimeEqual", () => {
  it("returns true only for identical strings", async () => {
    await expect(constantTimeEqual("correct horse", "correct horse")).resolves.toBe(true);
    await expect(constantTimeEqual("", "")).resolves.toBe(true);
    await expect(constantTimeEqual("한약 배치", "한약 배치")).resolves.toBe(true);
    await expect(constantTimeEqual("correct horse", "correct horsf")).resolves.toBe(false);
    await expect(constantTimeEqual("Xorrect horse", "correct horse")).resolves.toBe(false);
  });

  it("handles different lengths", async () => {
    await expect(constantTimeEqual("abc", "abcd")).resolves.toBe(false);
    await expect(constantTimeEqual("abcd", "abc")).resolves.toBe(false);
    await expect(constantTimeEqual("", "a")).resolves.toBe(false);
    await expect(constantTimeEqual("a".repeat(10_000), "a".repeat(10_001))).resolves.toBe(false);
  });
});

describe("isBearerAllowedRoute", () => {
  it.each([
    ["PUT", "/api/logs/2026-01-01"],
    ["PUT", "/api/logs/2026-12-01"],
    ["PUT", "/api/logs/9999-99-99"],
    ["PUT", "/api/logs/2026%2D12%2D01"],
    ["POST", "/api/parse-note"],
    ["POST", "/api/logs/quick"],
  ])("allows %s %s", (method, path) => {
    expect(isBearerAllowedRoute(method, path)).toBe(true);
  });

  it.each([
    ["GET", "/api/logs/2026-01-01"],
    ["POST", "/api/logs/2026-01-01"],
    ["PATCH", "/api/logs/2026-01-01"],
    ["DELETE", "/api/logs/2026-01-01"],
    ["put", "/api/logs/2026-01-01"],
    ["PUT", "/api/logs/not-a-date-but-one-segment"],
    ["PUT", "/api/logs/not-a-date"],
    ["PUT", "/api/logs/2026-1-01"],
    ["PUT", "/api/logs/2026-12-011"],
    ["PUT", "/api/logs/20261201"],
    ["PUT", "/api/logs/2026-12-01%20"],
    ["PUT", "/api/logs/%202026-12-01"],
    ["PUT", "/api/logs/2026-12-01%0A"],
    ["PUT", "/api/logs/２０２６-12-01"],
    ["PUT", "/api/logs/quick"],
    ["PUT", "/api/logs/qu%69ck"],
    ["PUT", "/api/logs/%2F"],
    ["PUT", "/api/logs/%E0%A4%A"],
    ["PUT", "/api/logs"],
    ["PUT", "/api/logs/"],
    ["PUT", "/api/logs/2026-01-01/"],
    ["PUT", "/api/logs/2026-01-01/extra"],
    ["PUT", "/api/regimens/2026-01-01"],
    ["GET", "/api/logs/quick"],
    ["PUT", "/api/parse-note"],
    ["GET", "/api/parse-note"],
    ["POST", "/api/parse-note/"],
    ["POST", "/api/logs/quick/"],
    ["POST", "/api/logs"],
    ["GET", "/api/logs"],
    ["GET", "/api/today"],
    ["POST", "/api/briefs/weekly"],
    ["POST", "/api/briefs/clinic"],
    ["GET", "/api/export"],
    ["POST", "/api/regimens"],
    ["PATCH", "/api/regimens/abc"],
    ["POST", "/api/push/subscribe"],
    ["POST", "/api/auth/logout"],
    ["POST", "/api/auth/login"],
    ["GET", "/"],
  ])("denies %s %s", (method, path) => {
    expect(isBearerAllowedRoute(method, path)).toBe(false);
  });
});

describe("verifyBearer", () => {
  const put = (authorization?: string) => request("/api/logs/2026-12-01", { method: "PUT", authorization });

  it("accepts exactly `Bearer <token>`", async () => {
    await expect(verifyBearer(put(`Bearer ${SHORTCUT_TOKEN}`))).resolves.toBe(true);
  });

  it("is disabled when SHORTCUT_API_TOKEN is empty", async () => {
    vi.stubEnv("SHORTCUT_API_TOKEN", "");
    await expect(verifyBearer(put("Bearer "))).resolves.toBe(false);
    await expect(verifyBearer(put("Bearer"))).resolves.toBe(false);
    await expect(verifyBearer(put(`Bearer ${SHORTCUT_TOKEN}`))).resolves.toBe(false);
  });

  it("is disabled when SHORTCUT_API_TOKEN is unset", async () => {
    vi.stubEnv("SHORTCUT_API_TOKEN", undefined);
    await expect(verifyBearer(put(`Bearer ${SHORTCUT_TOKEN}`))).resolves.toBe(false);
  });

  it("is disabled when SHORTCUT_API_TOKEN is 31 chars, enabled at 32", async () => {
    const short = "k".repeat(31);
    vi.stubEnv("SHORTCUT_API_TOKEN", short);
    await expect(verifyBearer(put(`Bearer ${short}`))).resolves.toBe(false);

    const minimum = "k".repeat(32);
    vi.stubEnv("SHORTCUT_API_TOKEN", minimum);
    await expect(verifyBearer(put(`Bearer ${minimum}`))).resolves.toBe(true);
  });

  it.each([
    ["no header", undefined],
    ["bare token", SHORTCUT_TOKEN],
    ["lowercase scheme", `bearer ${SHORTCUT_TOKEN}`],
    ["Basic scheme", `Basic ${SHORTCUT_TOKEN}`],
    ["Token scheme", `Token ${SHORTCUT_TOKEN}`],
    ["double space", `Bearer  ${SHORTCUT_TOKEN}`],
    ["tab separator", `Bearer\t${SHORTCUT_TOKEN}`],
    ["trailing garbage", `Bearer ${SHORTCUT_TOKEN} extra`],
    ["wrong token", `Bearer ${"z".repeat(48)}`],
    ["token prefix", `Bearer ${SHORTCUT_TOKEN.slice(0, -1)}`],
    ["token plus one", `Bearer ${SHORTCUT_TOKEN}s`],
  ])("rejects %s", async (_label, header) => {
    await expect(verifyBearer(put(header))).resolves.toBe(false);
  });
});

describe("requireUser", () => {
  const bearer = `Bearer ${SHORTCUT_TOKEN}`;

  async function expect401(result: Awaited<ReturnType<typeof requireUser>>) {
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(401);
    await expect(result.response.json()).resolves.toEqual({
      error: { code: "unauthorized", message: expect.any(String) },
    });
  }

  it("accepts a valid session cookie", async () => {
    const token = await createSessionToken(USER);
    const result = await requireUser(request("/api/today", { cookie: `other=1; ${sessionCookieName()}=${token}` }));
    expect(result).toEqual({ ok: true, userId: USER, via: "cookie" });
  });

  it("prefers the cookie when both cookie and bearer are present", async () => {
    const token = await createSessionToken(USER);
    const result = await requireUser(
      request("/api/logs/2026-12-01", {
        method: "PUT",
        cookie: `${sessionCookieName()}=${token}`,
        authorization: bearer,
        headers: SAME_ORIGIN,
      }),
      { allowBearer: true },
    );
    expect(result).toMatchObject({ ok: true, via: "cookie" });
  });

  it("falls back to a valid bearer when a cookie write fails the same-origin check", async () => {
    const token = await createSessionToken(USER);
    const result = await requireUser(
      request("/api/logs/2026-12-01", { method: "PUT", cookie: `${sessionCookieName()}=${token}`, authorization: bearer }),
      { allowBearer: true },
    );
    expect(result).toEqual({ ok: true, userId: USER, via: "bearer" });
  });

  it("accepts the bearer only with allowBearer on an allowlisted route", async () => {
    await expect(
      requireUser(request("/api/logs/2026-12-01", { method: "PUT", authorization: bearer }), { allowBearer: true }),
    ).resolves.toEqual({ ok: true, userId: USER, via: "bearer" });
    await expect(
      requireUser(request("/api/logs/quick", { method: "POST", authorization: bearer }), { allowBearer: true }),
    ).resolves.toMatchObject({ ok: true, via: "bearer" });
    await expect(
      requireUser(request("/api/parse-note", { method: "POST", authorization: bearer }), { allowBearer: true }),
    ).resolves.toMatchObject({ ok: true, via: "bearer" });
  });

  it("rejects the bearer when allowBearer is not set", async () => {
    await expect401(await requireUser(request("/api/logs/2026-12-01", { method: "PUT", authorization: bearer })));
  });

  it("rejects the bearer on /api/today even with allowBearer", async () => {
    await expect401(await requireUser(request("/api/today", { authorization: bearer }), { allowBearer: true }));
    await expect401(
      await requireUser(request("/api/briefs/weekly", { method: "POST", authorization: bearer }), { allowBearer: true }),
    );
  });

  it("rejects a wrong bearer token", async () => {
    await expect401(
      await requireUser(request("/api/logs/2026-12-01", { method: "PUT", authorization: "Bearer nope" }), {
        allowBearer: true,
      }),
    );
  });

  it("rejects missing, tampered, and foreign-secret cookies", async () => {
    await expect401(await requireUser(request("/api/today")));

    const token = await createSessionToken(USER);
    await expect401(await requireUser(request("/api/today", { cookie: `${sessionCookieName()}=${token}x` })));
    await expect401(await requireUser(request("/api/today", { cookie: `not_${sessionCookieName()}=${token}` })));

    vi.stubEnv("SESSION_SECRET", SECRET_B);
    await expect401(await requireUser(request("/api/today", { cookie: `${sessionCookieName()}=${token}` })));
  });
});

describe("CSRF same-origin check (SPEC §6)", () => {
  const cookieFor = async () => `${sessionCookieName()}=${await createSessionToken(USER)}`;
  const bearer = `Bearer ${SHORTCUT_TOKEN}`;

  async function expect403(result: Awaited<ReturnType<typeof requireUser>>) {
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(403);
    expect(result.response.headers.get("cache-control")).toBe("no-store");
    await expect(result.response.json()).resolves.toEqual({
      error: { code: "forbidden", message: expect.any(String) },
    });
  }

  it("checks every method except GET, HEAD and OPTIONS", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "patch", "PROPFIND"]) {
      expect(isCsrfCheckedMethod(method)).toBe(true);
    }
    for (const method of ["GET", "HEAD", "OPTIONS", "get"]) expect(isCsrfCheckedMethod(method)).toBe(false);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])("allows a cookie %s with a matching Origin", async (method) => {
    const result = await requireUser(
      request("/api/regimens", { method, cookie: await cookieFor(), headers: SAME_ORIGIN }),
    );
    expect(result).toEqual({ ok: true, userId: USER, via: "cookie" });
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])("rejects a cookie %s with neither Origin nor Referer", async (method) => {
    await expect403(
      await requireUser(request("/api/regimens", { method, cookie: await cookieFor(), headers: { host: "localhost:3000" } })),
    );
  });

  it.each([
    ["cross-site", "https://evil.example"],
    ["same host, other port", "http://localhost:4000"],
    ["subdomain", "http://app.localhost:3000"],
    ["null (sandboxed / privacy-sensitive)", "null"],
    ["unparsable", "not a url"],
    ["empty", ""],
    ["non-http scheme", "chrome-extension://abcdef"],
    ["two origins", "http://localhost:3000, http://evil.example"],
  ])("rejects a cookie POST with Origin: %s", async (_label, origin) => {
    await expect403(
      await requireUser(
        request("/api/regimens", { method: "POST", cookie: await cookieFor(), headers: { host: "localhost:3000", origin } }),
      ),
    );
  });

  it("does not fall back to Referer when a bad Origin is present", async () => {
    await expect403(
      await requireUser(
        request("/api/regimens", {
          method: "POST",
          cookie: await cookieFor(),
          headers: { host: "localhost:3000", origin: "null", referer: "http://localhost:3000/settings" },
        }),
      ),
    );
  });

  it("accepts a same-origin Referer when Origin is absent", async () => {
    const result = await requireUser(
      request("/api/regimens", {
        method: "POST",
        cookie: await cookieFor(),
        headers: { host: "localhost:3000", referer: "http://localhost:3000/settings?tab=regimens" },
      }),
    );
    expect(result).toMatchObject({ ok: true, via: "cookie" });
  });

  it("rejects a cross-site or unparsable Referer when Origin is absent", async () => {
    for (const referer of ["https://evil.example/page", "::::"]) {
      await expect403(
        await requireUser(
          request("/api/regimens", { method: "POST", cookie: await cookieFor(), headers: { host: "localhost:3000", referer } }),
        ),
      );
    }
  });

  it("compares host[:port] case-insensitively and normalizes default ports", () => {
    const post = (headers: Record<string, string>) => request("/api/regimens", { method: "POST", headers });
    expect(isSameOriginRequest(post({ host: "LOCALHOST:3000", origin: "http://localhost:3000" }))).toBe(true);
    expect(isSameOriginRequest(post({ host: "pmos.example", origin: "https://PMOS.example" }))).toBe(true);
    expect(isSameOriginRequest(post({ host: "pmos.example:443", origin: "https://pmos.example" }))).toBe(true);
    expect(isSameOriginRequest(post({ host: "pmos.example:8443", origin: "https://pmos.example" }))).toBe(false);
  });

  it("rejects a missing or malformed Host header when APP_ORIGIN is not set", () => {
    const post = (headers: Record<string, string>) => request("/api/regimens", { method: "POST", headers });
    expect(isSameOriginRequest(post({ origin: "http://localhost:3000" }))).toBe(false);
    expect(isSameOriginRequest(post({ host: "localhost:3000@evil.example", origin: "http://localhost:3000" }))).toBe(false);
    expect(isSameOriginRequest(post({ host: "localhost:3000/x", origin: "http://localhost:3000" }))).toBe(false);
  });

  it("uses APP_ORIGIN when pinned: exact origin match only, Host ignored", async () => {
    vi.stubEnv("APP_ORIGIN", "https://pmos.example");
    const cookie = await cookieFor();
    const ok = await requireUser(
      request("/api/regimens", { method: "POST", cookie, headers: { host: "internal:8080", origin: "https://pmos.example" } }),
    );
    expect(ok).toMatchObject({ ok: true, via: "cookie" });

    const viaReferer = await requireUser(
      request("/api/regimens", { method: "POST", cookie, headers: { referer: "https://pmos.example/settings" } }),
    );
    expect(viaReferer).toMatchObject({ ok: true, via: "cookie" });

    // Matching the Host header is not enough once APP_ORIGIN is set.
    await expect403(
      await requireUser(
        request("/api/regimens", { method: "POST", cookie, headers: { host: "localhost:3000", origin: "http://localhost:3000" } }),
      ),
    );
    await expect403(
      await requireUser(
        request("/api/regimens", { method: "POST", cookie, headers: { origin: "http://pmos.example" } }),
      ),
    );
  });

  it("exempts GET and HEAD cookie requests", async () => {
    const cookie = await cookieFor();
    for (const method of ["GET", "HEAD"]) {
      await expect(requireUser(request("/api/today", { method, cookie }))).resolves.toMatchObject({ ok: true, via: "cookie" });
    }
  });

  it("exempts bearer requests on allowlisted routes (Shortcuts send no Origin)", async () => {
    await expect(
      requireUser(request("/api/logs/2026-12-01", { method: "PUT", authorization: bearer }), { allowBearer: true }),
    ).resolves.toEqual({ ok: true, userId: USER, via: "bearer" });
    await expect(
      requireUser(request("/api/logs/quick", { method: "POST", authorization: bearer, headers: { origin: "null" } }), {
        allowBearer: true,
      }),
    ).resolves.toMatchObject({ ok: true, via: "bearer" });
  });

  it("returns 403 (not bearer) for a failing cookie write when the route does not allow the bearer", async () => {
    await expect403(
      await requireUser(
        request("/api/regimens", { method: "POST", cookie: await cookieFor(), authorization: bearer }),
        { allowBearer: true },
      ),
    );
  });

  it("forbiddenResponse() is a 403 ApiError with no-store", async () => {
    const res = forbiddenResponse("nope");
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({ error: { code: "forbidden", message: "nope" } });
  });
});
