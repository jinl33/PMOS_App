import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { GET as today } from "@/app/api/today/route";
import { createSessionToken, SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth/session";
import { jsonRequest, makeRequest, PASSCODE, SHORTCUT_TOKEN, stubAuthEnv, USER } from "./helpers";

let cookie: string;

beforeEach(async () => {
  stubAuthEnv();
  cookie = `${SESSION_COOKIE_NAME}=${await createSessionToken(USER)}`;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function sessionCookieFrom(res: Response): { header: string; value: string } {
  const header = res.headers.get("set-cookie") ?? "";
  const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]*)`).exec(header);
  return { header, value: match?.[1] ?? "" };
}

async function expectApiError(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  await expect(res.json()).resolves.toEqual({ error: { code, message: expect.any(String) } });
}

describe("POST /api/auth/login", () => {
  it("rejects a wrong passcode with 401 after at least 400 ms, without a cookie", async () => {
    const started = performance.now();
    const res = await login(jsonRequest("/api/auth/login", { passcode: "definitely wrong" }));
    const elapsed = performance.now() - started;
    await expectApiError(res, 401, "unauthorized");
    expect(elapsed).toBeGreaterThanOrEqual(400);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("accepts the correct passcode: 200 + HttpOnly; SameSite=lax; Path=/; Max-Age=2592000; no Secure outside production", async () => {
    const res = await login(jsonRequest("/api/auth/login", { passcode: PASSCODE }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
    const { header, value } = sessionCookieFrom(res);
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=lax/i);
    expect(header).toMatch(/Path=\/(;|$)/);
    expect(header).toMatch(/Max-Age=2592000/);
    expect(header).not.toMatch(/Secure/i);
    await expect(verifySessionToken(decodeURIComponent(value))).resolves.toEqual({ userId: USER });
  });

  it("sets Secure on the cookie when NODE_ENV=production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const res = await login(jsonRequest("/api/auth/login", { passcode: PASSCODE }));
    expect(res.status).toBe(200);
    expect(sessionCookieFrom(res).header).toMatch(/;\s*Secure/i);
  });

  it("treats the published placeholder passcode as misconfiguration (500), even when submitted", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubEnv("APP_PASSCODE", "change-me-at-least-8-chars");
    for (const passcode of ["change-me-at-least-8-chars", "anything else"]) {
      const res = await login(jsonRequest("/api/auth/login", { passcode }));
      await expectApiError(res, 500, "internal_error");
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    const logged = errors.mock.calls.flat().join(" ");
    expect(logged).toMatch(/APP_PASSCODE/);
    expect(logged).not.toContain("change-me-at-least-8-chars");
  });

  it("returns a generic 500 when APP_PASSCODE is missing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubEnv("APP_PASSCODE", undefined);
    const res = await login(jsonRequest("/api/auth/login", { passcode: PASSCODE }));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: { code: "internal_error", message: expect.any(String) } });
    expect(JSON.stringify(body)).not.toMatch(/APP_PASSCODE|EnvError/);
  });

  it("warns once in production when APP_PASSCODE is shorter than 8 characters, but still works", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_PASSCODE", "1234567");
    for (let i = 0; i < 2; i++) {
      expect((await login(jsonRequest("/api/auth/login", { passcode: "1234567" }))).status).toBe(200);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/APP_PASSCODE/);
    expect(String(warn.mock.calls[0][0])).not.toContain("1234567");
  });

  it("rejects text/plain with 415 (CSRF hardening)", async () => {
    const res = await login(
      makeRequest("/api/auth/login", {
        method: "POST",
        contentType: "text/plain",
        body: JSON.stringify({ passcode: PASSCODE }),
      }),
    );
    expect(res.status).toBe(415);
    await expect(res.json()).resolves.toEqual({
      error: { code: "validation_error", message: "Content-Type must be application/json" },
    });
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("rejects invalid JSON with 400 validation_error", async () => {
    const res = await login(
      makeRequest("/api/auth/login", { method: "POST", contentType: "application/json", body: '{"passcode": oops' }),
    );
    await expectApiError(res, 400, "validation_error");
  });

  it("never echoes submitted values in validation errors", async () => {
    const res = await login(jsonRequest("/api/auth/login", { passcode: "hunter2-secret", "leaky-key-name": 1 }));
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).not.toContain("hunter2-secret");
    expect(text).not.toContain("leaky-key-name");
  });
});

describe("POST /api/auth/logout", () => {
  it("clears the cookie for a signed-in user", async () => {
    const res = await logout(makeRequest("/api/auth/logout", { method: "POST", cookie }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
    const { header, value } = sessionCookieFrom(res);
    expect(value).toBe("");
    expect(header).toMatch(/Max-Age=0/);
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/Path=\//);
  });

  it("returns 401 without a cookie", async () => {
    const res = await logout(makeRequest("/api/auth/logout", { method: "POST" }));
    await expectApiError(res, 401, "unauthorized");
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("GET /api/today (M1 stub)", () => {
  it("returns 401 without auth", async () => {
    await expectApiError(await today(makeRequest("/api/today")), 401, "unauthorized");
  });

  it("returns 501 not_implemented with a valid cookie", async () => {
    await expectApiError(await today(makeRequest("/api/today", { cookie })), 501, "not_implemented");
  });

  it("returns 401 with a valid Shortcut bearer (cookie-only route)", async () => {
    await expectApiError(await today(makeRequest("/api/today", { bearer: SHORTCUT_TOKEN })), 401, "unauthorized");
  });
});
