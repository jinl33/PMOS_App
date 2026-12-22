import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { GET as today } from "@/app/api/today/route";
import { createSessionToken, sessionCookieName, verifySessionToken } from "@/lib/auth/session";
import { TodayResponseSchema, type Regimen } from "@/lib/domain/types";
import { getLog, listLogsUpTo, listRegimens } from "@/lib/server/repo";
import { HOST, jsonRequest, makeRequest, PASSCODE, SHORTCUT_TOKEN, stubAuthEnv, USER } from "./helpers";

// The unit project has no database: GET /api/today reads through a mocked repo here.
// Real-DB coverage lives in tests/integration.
vi.mock("@/lib/server/repo", () => ({
  getLog: vi.fn(async () => null),
  listLogsUpTo: vi.fn(async () => []),
  listRegimens: vi.fn(async () => []),
}));

let cookie: string;

beforeEach(async () => {
  stubAuthEnv();
  cookie = `${sessionCookieName()}=${await createSessionToken(USER)}`;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function sessionCookieFrom(res: Response): { header: string; value: string } {
  const header = res.headers.get("set-cookie") ?? "";
  const match = new RegExp(`${sessionCookieName()}=([^;]*)`).exec(header);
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

  it("production: sets __Host-pmos_session with Secure, Path=/ and no Domain", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const res = await login(jsonRequest("/api/auth/login", { passcode: PASSCODE }));
    expect(res.status).toBe(200);
    const header = res.headers.get("set-cookie") ?? "";
    expect(header).toMatch(/^__Host-pmos_session=/);
    expect(header).toMatch(/;\s*Secure/i);
    expect(header).toMatch(/;\s*Path=\/(;|$)/);
    expect(header).not.toMatch(/Domain=/i);
    expect(header).toMatch(/HttpOnly/i);
    const value = /^__Host-pmos_session=([^;]*)/.exec(header)?.[1] ?? "";
    await expect(verifySessionToken(decodeURIComponent(value))).resolves.toEqual({ userId: USER });
  });

  it("outside production: sets pmos_session (no __Host- prefix)", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const res = await login(jsonRequest("/api/auth/login", { passcode: PASSCODE }));
    expect(res.headers.get("set-cookie") ?? "").toMatch(/^pmos_session=/);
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
  it("clears the cookie for a signed-in user (same-origin)", async () => {
    const res = await logout(makeRequest("/api/auth/logout", { method: "POST", cookie, sameOrigin: true }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
    const { header, value } = sessionCookieFrom(res);
    expect(value).toBe("");
    expect(header).toMatch(/Max-Age=0/);
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/Path=\//);
  });

  it("production: clears __Host-pmos_session with the same Secure / Path=/ attributes", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const prodCookie = `__Host-pmos_session=${await createSessionToken(USER)}`;
    const res = await logout(makeRequest("/api/auth/logout", { method: "POST", cookie: prodCookie, sameOrigin: true }));
    expect(res.status).toBe(200);
    const header = res.headers.get("set-cookie") ?? "";
    expect(header).toMatch(/^__Host-pmos_session=;/);
    expect(header).toMatch(/Max-Age=0/);
    expect(header).toMatch(/;\s*Secure/i);
    expect(header).toMatch(/;\s*Path=\/(;|$)/);
    expect(header).not.toMatch(/Domain=/i);
  });

  it("production: the plain pmos_session cookie is not a session (401)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const res = await logout(makeRequest("/api/auth/logout", { method: "POST", cookie, sameOrigin: true }));
    await expectApiError(res, 401, "unauthorized");
  });

  it("returns 401 without a cookie", async () => {
    const res = await logout(makeRequest("/api/auth/logout", { method: "POST" }));
    await expectApiError(res, 401, "unauthorized");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("returns 403 forbidden for a cookie POST without Origin or Referer (CSRF)", async () => {
    const res = await logout(makeRequest("/api/auth/logout", { method: "POST", cookie, headers: { host: HOST } }));
    await expectApiError(res, 403, "forbidden");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("returns 403 forbidden for a cookie POST from a cross-site Origin", async () => {
    const res = await logout(
      makeRequest("/api/auth/logout", {
        method: "POST",
        cookie,
        headers: { host: HOST, origin: "https://evil.example" },
      }),
    );
    await expectApiError(res, 403, "forbidden");
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("GET /api/today (auth + wiring, mocked repo)", () => {
  it("returns 401 without auth", async () => {
    await expectApiError(await today(makeRequest("/api/today")), 401, "unauthorized");
  });

  it("returns 200 TodayResponse with a valid cookie, computing the count from the repo data", async () => {
    const pill: Regimen = {
      id: "0b7a1f4e-2c3d-4e5f-8a9b-0c1d2e3f4a5b",
      type: "western_med",
      label: "Oral Contraceptive (Stopped)",
      clinicName: null,
      focusTags: [],
      startedAt: "2025-01-01",
      endedAt: "2026-10-02",
      isBaselinePillStop: true,
      notes: null,
      createdAt: "2025-01-01T00:00:00.000Z",
    };
    vi.mocked(listRegimens).mockResolvedValueOnce([pill]);

    const res = await today(makeRequest("/api/today?date=2026-12-01", { cookie }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = TodayResponseSchema.parse(await res.json());
    expect(body).toMatchObject({
      date: "2026-12-01",
      log: null,
      activeRegimens: [],
      amenorrheaState: { anchorType: "pill_stop", anchorDate: "2026-10-02", daysWithoutNaturalBleed: 60 },
      headerRegimenLabel: null,
    });
    expect(getLog).toHaveBeenCalledWith(USER, "2026-12-01");
    expect(listLogsUpTo).toHaveBeenCalledWith(USER, "2026-12-01");
  });

  it("returns 400 for an invalid ?date", async () => {
    await expectApiError(await today(makeRequest("/api/today?date=9999-99-99", { cookie })), 400, "validation_error");
  });

  it("returns 401 with a valid Shortcut bearer (cookie-only route)", async () => {
    await expectApiError(await today(makeRequest("/api/today", { bearer: SHORTCUT_TOKEN })), 401, "unauthorized");
  });
});
