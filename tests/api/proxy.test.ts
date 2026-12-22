import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken, sessionCookieName } from "@/lib/auth/session";
import { proxy } from "@/proxy";
import { isPassThrough, makeRequest, ORIGIN, SHORTCUT_TOKEN, stubAuthEnv, USER } from "./helpers";

let cookie: string;

beforeEach(async () => {
  stubAuthEnv();
  cookie = `${sessionCookieName()}=${await createSessionToken(USER)}`;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function expect401Json(res: Response) {
  expect(res.status).toBe(401);
  expect(isPassThrough(res)).toBe(false);
  expect(res.headers.get("content-type")).toMatch(/application\/json/);
  await expect(res.json()).resolves.toEqual({ error: { code: "unauthorized", message: expect.any(String) } });
}

describe("proxy: session cookie name by NODE_ENV (M4 __Host- prefix)", () => {
  it("production: __Host-pmos_session passes; plain pmos_session does not", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const token = await createSessionToken(USER);
    expect(isPassThrough(await proxy(makeRequest("/api/today", { cookie: `__Host-pmos_session=${token}` })))).toBe(true);
    expect((await proxy(makeRequest("/api/today", { cookie: `pmos_session=${token}` }))).status).toBe(401);
    const page = await proxy(makeRequest("/timeline", { cookie: `pmos_session=${token}` }));
    expect(page.status).toBe(307);
    expect(isPassThrough(await proxy(makeRequest("/timeline", { cookie: `__Host-pmos_session=${token}` })))).toBe(true);
  });

  it("outside production: pmos_session passes; __Host-pmos_session does not", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const token = await createSessionToken(USER);
    expect(isPassThrough(await proxy(makeRequest("/api/today", { cookie: `pmos_session=${token}` })))).toBe(true);
    expect((await proxy(makeRequest("/api/today", { cookie: `__Host-pmos_session=${token}` }))).status).toBe(401);
  });
});

describe("proxy: /api/*", () => {
  it("rejects unauthenticated GET /api/today with 401 JSON", async () => {
    await expect401Json(await proxy(makeRequest("/api/today")));
  });

  it("rejects a valid bearer on GET /api/today (not allowlisted)", async () => {
    await expect401Json(await proxy(makeRequest("/api/today", { bearer: SHORTCUT_TOKEN })));
  });

  it("passes a valid session cookie through", async () => {
    expect(isPassThrough(await proxy(makeRequest("/api/today", { cookie })))).toBe(true);
  });

  it("passes a valid bearer on PUT /api/logs/2026-12-01", async () => {
    const res = await proxy(makeRequest("/api/logs/2026-12-01", { method: "PUT", bearer: SHORTCUT_TOKEN }));
    expect(isPassThrough(res)).toBe(true);
  });

  it("passes a valid bearer on POST /api/logs/quick and POST /api/parse-note", async () => {
    for (const path of ["/api/logs/quick", "/api/parse-note"]) {
      expect(isPassThrough(await proxy(makeRequest(path, { method: "POST", bearer: SHORTCUT_TOKEN })))).toBe(true);
    }
  });

  it("rejects a valid bearer on PUT /api/logs/not-a-date and PUT /api/logs/quick", async () => {
    await expect401Json(await proxy(makeRequest("/api/logs/not-a-date", { method: "PUT", bearer: SHORTCUT_TOKEN })));
    await expect401Json(await proxy(makeRequest("/api/logs/quick", { method: "PUT", bearer: SHORTCUT_TOKEN })));
  });

  it("rejects a wrong bearer on an allowlisted route", async () => {
    await expect401Json(
      await proxy(makeRequest("/api/logs/2026-12-01", { method: "PUT", bearer: "x".repeat(64) })),
    );
  });

  it("rejects a forged cookie", async () => {
    await expect401Json(await proxy(makeRequest("/api/today", { cookie: `${cookie}A` })));
  });

  it("rejects a cookie minted before APP_PASSCODE changed", async () => {
    vi.stubEnv("APP_PASSCODE", "a brand new passphrase");
    await expect401Json(await proxy(makeRequest("/api/today", { cookie })));
  });

  it("passes /api/health and /api/auth/login through without auth", async () => {
    expect(isPassThrough(await proxy(makeRequest("/api/health")))).toBe(true);
    expect(isPassThrough(await proxy(makeRequest("/api/auth/login", { method: "POST" })))).toBe(true);
  });
});

describe("proxy: pages", () => {
  it("redirects a page without a cookie to /login?next=<path+search> (307)", async () => {
    const res = await proxy(makeRequest("/timeline?range=30"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/login?next=%2Ftimeline%3Frange%3D30`);

    const root = await proxy(makeRequest("/"));
    expect(root.status).toBe(307);
    expect(root.headers.get("location")).toBe(`${ORIGIN}/login?next=%2F`);
  });

  it("passes a page with a valid cookie through", async () => {
    expect(isPassThrough(await proxy(makeRequest("/", { cookie })))).toBe(true);
  });

  it("redirects /login with a valid cookie to / (307)", async () => {
    const res = await proxy(makeRequest("/login", { cookie }));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/`);
  });

  it("serves /login without a cookie", async () => {
    expect(isPassThrough(await proxy(makeRequest("/login")))).toBe(true);
  });
});

describe("proxy: fails closed on misconfiguration", () => {
  it.each([
    ["missing", undefined],
    ["placeholder", "change-me-at-least-8-chars"],
  ])("APP_PASSCODE %s → nothing passes through", async (_label, value) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubEnv("APP_PASSCODE", value);

    const api = await proxy(makeRequest("/api/today", { cookie }));
    expect(api.status).toBe(500);
    expect(isPassThrough(api)).toBe(false);
    await expect(api.json()).resolves.toEqual({ error: { code: "internal_error", message: expect.any(String) } });

    const bearer = await proxy(makeRequest("/api/logs/2026-12-01", { method: "PUT", bearer: SHORTCUT_TOKEN }));
    expect(bearer.status).toBe(500);

    const page = await proxy(makeRequest("/", { cookie }));
    expect(page.status).toBe(307);
    expect(page.headers.get("location")).toBe(`${ORIGIN}/login`);

    // The log names the variable, never a value.
    const logged = vi.mocked(console.error).mock.calls.flat().join(" ");
    expect(logged).toMatch(/APP_PASSCODE/);
    expect(logged).not.toContain("change-me-at-least-8-chars");
  });
});
