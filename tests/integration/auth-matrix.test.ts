/**
 * Auth / CSRF / bearer matrix across every /api route (waves 1 and 2), plus user isolation.
 */
import type { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as catchAll } from "@/app/api/[...slug]/route";
import { POST as clinicBrief } from "@/app/api/briefs/clinic/route";
import { POST as weeklyBrief } from "@/app/api/briefs/weekly/route";
import { GET as exportRoute } from "@/app/api/export/route";
import { GET as logsRange } from "@/app/api/logs/route";
import { PUT as putLog } from "@/app/api/logs/[date]/route";
import { POST as quick } from "@/app/api/logs/quick/route";
import { POST as parseNote } from "@/app/api/parse-note/route";
import { POST as subscribe } from "@/app/api/push/subscribe/route";
import { GET as listRegimens, POST as createRegimen } from "@/app/api/regimens/route";
import { PATCH as patchRegimen } from "@/app/api/regimens/[id]/route";
import { GET as today } from "@/app/api/today/route";
import { closePool } from "@/db";
import {
  anonRequest,
  bearerRequest,
  BASE_URL,
  cookieRequest,
  ctx,
  expectApiError,
  insertLog,
  insertRegimen,
  OTHER_USER,
  resetDb,
  rowCount,
  stubIntegrationEnv,
  USER,
  type RequestOptions,
} from "./helpers";

const REGIMEN_ID = "3f2b8a52-7c1d-4e9a-9b6f-0a1b2c3d4e5f";

type Builder = (path: string, opts?: RequestOptions) => NextRequest | Promise<NextRequest>;

interface RouteCase {
  name: string;
  path: string;
  method: string;
  json?: unknown;
  call: (request: NextRequest) => Promise<Response>;
  bearerAllowed: boolean;
}

const ROUTES: RouteCase[] = [
  { name: "GET /api/today", path: "/api/today?date=2026-12-01", method: "GET", call: (r) => today(r), bearerAllowed: false },
  {
    name: "GET /api/logs",
    path: "/api/logs?from=2026-11-01&to=2026-11-30",
    method: "GET",
    call: (r) => logsRange(r),
    bearerAllowed: false,
  },
  {
    name: "PUT /api/logs/:date",
    path: "/api/logs/2026-12-01",
    method: "PUT",
    json: { energyLevel: 2 },
    call: (r) => putLog(r, ctx({ date: "2026-12-01" })),
    bearerAllowed: true,
  },
  {
    name: "POST /api/logs/quick",
    path: "/api/logs/quick",
    method: "POST",
    json: { action: "increment_han_yak" },
    call: (r) => quick(r),
    bearerAllowed: true,
  },
  { name: "GET /api/regimens", path: "/api/regimens", method: "GET", call: (r) => listRegimens(r), bearerAllowed: false },
  {
    name: "POST /api/regimens",
    path: "/api/regimens",
    method: "POST",
    json: { type: "han_yak", label: "x", startedAt: "2026-12-01" },
    call: (r) => createRegimen(r),
    bearerAllowed: false,
  },
  {
    name: "PATCH /api/regimens/:id",
    path: `/api/regimens/${REGIMEN_ID}`,
    method: "PATCH",
    json: { label: "y" },
    call: (r) => patchRegimen(r, ctx({ id: REGIMEN_ID })),
    bearerAllowed: false,
  },
  { name: "GET /api/export", path: "/api/export", method: "GET", call: (r) => exportRoute(r), bearerAllowed: false },
  {
    name: "POST /api/push/subscribe",
    path: "/api/push/subscribe",
    method: "POST",
    json: { subscription: { endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "p", auth: "a" } } },
    call: (r) => subscribe(r),
    bearerAllowed: false,
  },
  {
    name: "POST /api/parse-note",
    path: "/api/parse-note",
    method: "POST",
    json: { logDate: "2026-12-01", rawNote: "아침 한약만 먹음" },
    call: (r) => parseNote(r),
    bearerAllowed: true,
  },
  {
    name: "POST /api/briefs/weekly",
    path: "/api/briefs/weekly",
    method: "POST",
    json: { dateTo: "2026-12-01", language: "en" },
    call: (r) => weeklyBrief(r),
    bearerAllowed: false,
  },
  {
    name: "POST /api/briefs/clinic",
    path: "/api/briefs/clinic",
    method: "POST",
    json: { briefType: "obgyn_visit", lookbackDays: 30, language: "en", dateTo: "2026-12-01" },
    call: (r) => clinicBrief(r),
    bearerAllowed: false,
  },
  { name: "GET /api/<unknown>", path: "/api/nope", method: "GET", call: (r) => catchAll(r), bearerAllowed: false },
];

const WRITES = ROUTES.filter((r) => r.method !== "GET");

async function send(route: RouteCase, build: Builder, headers?: Record<string, string | null>): Promise<Response> {
  return route.call(await build(route.path, { method: route.method, json: route.json, headers }));
}

beforeEach(async () => {
  stubIntegrationEnv();
  await resetDb();
});
afterEach(() => {
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await closePool();
});

describe("401 without credentials", () => {
  it.each(ROUTES.map((r) => [r.name, r] as const))("%s → 401", async (_name, route) => {
    await expectApiError(await send(route, anonRequest), 401, "unauthorized");
  });

  it("a forged cookie → 401", async () => {
    for (const route of ROUTES) {
      await expectApiError(await send(route, anonRequest, { cookie: "pmos_session=forged.value" }), 401, "unauthorized");
    }
  });
});

describe("Shortcut bearer allowlist", () => {
  it.each(ROUTES.filter((r) => !r.bearerAllowed).map((r) => [r.name, r] as const))(
    "%s rejects a valid bearer with 401",
    async (_name, route) => {
      await expectApiError(await send(route, bearerRequest), 401, "unauthorized");
    },
  );

  it.each(ROUTES.filter((r) => r.bearerAllowed).map((r) => [r.name, r] as const))(
    "%s accepts a valid bearer without Origin",
    async (_name, route) => {
      expect((await send(route, bearerRequest)).status).toBe(200);
    },
  );

  it("a wrong bearer on an allowlisted route → 401", async () => {
    for (const route of ROUTES.filter((r) => r.bearerAllowed)) {
      await expectApiError(await send(route, bearerRequest, { authorization: `Bearer ${"x".repeat(64)}` }), 401, "unauthorized");
    }
  });
});

describe("CSRF same-origin check on cookie writes", () => {
  it.each(WRITES.map((r) => [r.name, r] as const))("%s: no Origin/Referer → 403, nothing written", async (_name, route) => {
    await expectApiError(await send(route, cookieRequest, { origin: null }), 403, "forbidden");
    for (const table of ["daily_logs", "regimens", "generated_briefs", "push_subscriptions"] as const) {
      expect(await rowCount(table, USER), table).toBe(0);
    }
  });

  it.each(WRITES.map((r) => [r.name, r] as const))("%s: cross-site Origin → 403", async (_name, route) => {
    await expectApiError(await send(route, cookieRequest, { origin: "https://evil.example" }), 403, "forbidden");
  });

  it.each(WRITES.map((r) => [r.name, r] as const))("%s: Origin null → 403", async (_name, route) => {
    await expectApiError(await send(route, cookieRequest, { origin: "null" }), 403, "forbidden");
  });

  it("Referer fallback: same-origin Referer without Origin is accepted", async () => {
    const put = WRITES.find((r) => r.name === "PUT /api/logs/:date")!;
    const res = await send(put, cookieRequest, { origin: null, referer: `${BASE_URL}/` });
    expect(res.status).toBe(200);
  });

  it("APP_ORIGIN pinned: matching Origin OK even if Host differs; Host-matching Origin rejected", async () => {
    vi.stubEnv("APP_ORIGIN", "https://pmos.example");
    const put = WRITES.find((r) => r.name === "PUT /api/logs/:date")!;
    expect((await send(put, cookieRequest, { origin: "https://pmos.example", host: "10.0.0.5:3000" })).status).toBe(200);
    await expectApiError(await send(put, cookieRequest), 403, "forbidden");
  });

  it("a same-origin cookie write passes (control)", async () => {
    const put = WRITES.find((r) => r.name === "PUT /api/logs/:date")!;
    expect((await send(put, cookieRequest)).status).toBe(200);
  });
});

describe("user isolation", () => {
  it("another user's rows never appear in any response", async () => {
    const marker = "OTHER-USER-MARKER";
    const otherRegimen = await insertRegimen(OTHER_USER, {
      type: "western_med",
      label: marker,
      clinicName: marker,
      startedAt: "2025-01-01",
      endedAt: null,
      isBaselinePillStop: true,
    });
    await insertLog(OTHER_USER, "2026-11-15", { rawNote: marker, cycleSignal: "natural_period", hanYakDoses: 2 });
    await insertLog(OTHER_USER, "2026-12-01", { rawNote: marker });

    const reads: Array<[string, Response]> = [
      ["today", await today(await cookieRequest("/api/today?date=2026-12-01"))],
      ["logs", await logsRange(await cookieRequest("/api/logs?from=2026-11-01&to=2026-12-01"))],
      ["regimens", await listRegimens(await cookieRequest("/api/regimens"))],
      ["export", await exportRoute(await cookieRequest("/api/export"))],
      [
        "weekly brief",
        await weeklyBrief(
          await cookieRequest("/api/briefs/weekly", { method: "POST", json: { dateTo: "2026-12-01", language: "en" } }),
        ),
      ],
      [
        "clinic brief",
        await clinicBrief(
          await cookieRequest("/api/briefs/clinic", {
            method: "POST",
            json: { briefType: "obgyn_visit", lookbackDays: 30, language: "en", dateTo: "2026-12-01" },
          }),
        ),
      ],
    ];
    for (const [name, res] of reads) {
      expect(res.status, name).toBe(200);
      const text = await res.text();
      expect(text, name).not.toContain(marker);
      expect(text, name).not.toContain(otherRegimen);
      expect(text, name).not.toContain(OTHER_USER);
    }

    // The other user's active pill regimen must not suppress this user's count.
    const body = await (await today(await cookieRequest("/api/today?date=2026-12-01"))).json();
    expect(body.amenorrheaState.countSuppressedReason).toBeNull();

    // Briefs are stored for this user only; the other user's rows are untouched.
    expect(await rowCount("generated_briefs", OTHER_USER)).toBe(0);
    expect(await rowCount("generated_briefs", USER)).toBe(2);

    // A parse-note for the same date (bearer) lands in this user's own row only.
    const parsed = await parseNote(
      bearerRequest("/api/parse-note", { method: "POST", json: { logDate: "2026-12-01", rawNote: "피곤함" } }),
    );
    expect(parsed.status).toBe(200);
    expect(await parsed.text()).not.toContain(marker);

    // Writes for the same date land in this user's own row only.
    const put = await putLog(
      await cookieRequest("/api/logs/2026-12-01", { method: "PUT", json: { hanYakDoses: 1 } }),
      ctx({ date: "2026-12-01" }),
    );
    expect(put.status).toBe(200);
    expect(await put.text()).not.toContain(marker);
    expect(await rowCount("daily_logs", OTHER_USER)).toBe(2);
  });
});
