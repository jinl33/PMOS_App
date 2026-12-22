import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE as catchAllDelete, GET as catchAllGet, POST as catchAllPost } from "@/app/api/[...slug]/route";
import { GET as exportRoute } from "@/app/api/export/route";
import { POST as subscribe } from "@/app/api/push/subscribe/route";
import { closePool, getPool } from "@/db";
import { buildScenario } from "@/db/scenarios";
import { computeWindowStats } from "@/lib/domain/stats";
import { ExportResponseSchema, OkResponseSchema, WindowStatsSchema } from "@/lib/domain/types";
import { todayInTimeZone } from "@/lib/server/clock";
import { listAllLogs, listRegimens } from "@/lib/server/repo";
import {
  anonRequest,
  cookieRequest,
  expectApiError,
  insertBrief,
  insertLog,
  insertRegimen,
  OTHER_USER,
  resetDb,
  seedScenario,
  stubIntegrationEnv,
  USER,
} from "./helpers";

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

describe("GET /api/export", () => {
  it("returns every user row as ExportResponse with download headers, sorted, without push keys", async () => {
    const DAY = "2026-12-01";
    await seedScenario(USER, "transition-60", DAY);
    const stats = computeWindowStats({
      dateFrom: "2026-11-24",
      dateTo: "2026-11-30",
      logs: await listAllLogs(USER),
      regimens: await listRegimens(USER),
    });
    await insertBrief(USER, stats, "2026-11-24", "2026-11-30");
    await subscribe(
      await cookieRequest("/api/push/subscribe", {
        method: "POST",
        json: { subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "P256DH-SECRET", auth: "AUTH-SECRET" } } },
      }),
    );
    await insertRegimen(OTHER_USER, { label: "Other", startedAt: "2026-01-01" });
    await insertLog(OTHER_USER, "2026-11-30", { rawNote: "other user's note" });

    const res = await exportRoute(await cookieRequest("/api/export"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toBe(
      `attachment; filename="pmos-export-${todayInTimeZone("Asia/Seoul")}.json"`,
    );
    const text = await res.text();
    expect(text).not.toMatch(/P256DH-SECRET|AUTH-SECRET|fcm\.googleapis|other user's note|"Other"/);
    expect(text).not.toContain(USER);

    const body = ExportResponseSchema.parse(JSON.parse(text));
    const scenario = buildScenario("transition-60", DAY);
    expect(body.schemaVersion).toBe(1);
    expect(Number.isNaN(Date.parse(body.exportedAt))).toBe(false);
    expect(body.regimens).toHaveLength(scenario.regimens.length);
    expect(body.dailyLogs).toHaveLength(scenario.logs.length);
    const dates = body.dailyLogs.map((l) => l.logDate);
    expect(dates).toEqual([...dates].sort());
    const starts = body.regimens.map((r) => r.startedAt);
    expect(starts).toEqual([...starts].sort());
    expect(body.briefs).toHaveLength(1);
    expect(body.briefs[0]).toMatchObject({ briefType: "weekly_reflection", language: "en", dateFrom: "2026-11-24" });
    // The DTO is WindowStatsSchema output (schema defaults applied), exactly.
    expect(body.briefs[0].computedStats).toEqual(WindowStatsSchema.parse(stats));
  });

  it("returns empty arrays for a user with no data", async () => {
    const res = await exportRoute(await cookieRequest("/api/export"));
    const body = ExportResponseSchema.parse(await res.json());
    expect(body).toMatchObject({ schemaVersion: 1, regimens: [], dailyLogs: [], briefs: [] });
  });
});

describe("POST /api/push/subscribe", () => {
  const subscription = (endpoint: string, keys = { p256dh: "BPkey", auth: "authkey" }) => ({ endpoint, keys });
  const post = async (json: unknown) => subscribe(await cookieRequest("/api/push/subscribe", { method: "POST", json }));

  it("stores a valid subscription with reminder_hour 21 by default → { ok: true }", async () => {
    const res = await post({ subscription: subscription("https://fcm.googleapis.com/fcm/send/abc") });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(OkResponseSchema.parse(await res.json())).toEqual({ ok: true });
    const { rows } = await getPool().query("SELECT user_id, p256dh, auth, reminder_hour, enabled FROM push_subscriptions");
    expect(rows).toEqual([{ user_id: USER, p256dh: "BPkey", auth: "authkey", reminder_hour: 21, enabled: true }]);
  });

  it("upserts by endpoint: refreshes keys, sets a sent reminderHour, keeps it when omitted", async () => {
    const endpoint = "https://updates.push.services.mozilla.com/wpush/v2/abc";
    expect((await post({ subscription: subscription(endpoint), reminderHour: 20 })).status).toBe(200);
    expect((await post({ subscription: subscription(endpoint, { p256dh: "new-p", auth: "new-a" }) })).status).toBe(200);
    let rows = (await getPool().query("SELECT p256dh, auth, reminder_hour FROM push_subscriptions")).rows;
    expect(rows).toEqual([{ p256dh: "new-p", auth: "new-a", reminder_hour: 20 }]);

    await getPool().query("UPDATE push_subscriptions SET enabled = false");
    expect((await post({ subscription: subscription(endpoint), reminderHour: 7 })).status).toBe(200);
    rows = (await getPool().query("SELECT reminder_hour, enabled FROM push_subscriptions")).rows;
    expect(rows).toEqual([{ reminder_hour: 7, enabled: true }]);
  });

  it("the same endpoint owned by a different user → 409, their row untouched", async () => {
    const endpoint = "https://web.push.apple.com/QGv1";
    await getPool().query(
      "INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, reminder_hour) VALUES ($1, $2, 'theirs-p', 'theirs-a', 8)",
      [OTHER_USER, endpoint],
    );
    await expectApiError(await post({ subscription: subscription(endpoint), reminderHour: 22 }), 409, "conflict");
    const { rows } = await getPool().query("SELECT user_id, p256dh, reminder_hour FROM push_subscriptions");
    expect(rows).toEqual([{ user_id: OTHER_USER, p256dh: "theirs-p", reminder_hour: 8 }]);
  });

  it.each([
    "https://localhost/push",
    "https://api.localhost/push",
    "https://printer.local/push",
    "https://metadata.google.internal/push",
    "https://127.0.0.1/push",
    "https://0x7f.1/push",
    "https://10.0.0.8/push",
    "https://172.20.1.1/push",
    "https://192.168.0.10/push",
    "https://169.254.169.254/latest/meta-data",
    "https://100.64.1.1/push",
    "https://0.0.0.0/push",
    "https://[::1]/push",
    "https://[fe80::1]/push",
    "https://[fd00::1]/push",
    "https://[::ffff:127.0.0.1]/push",
    "https://[::ffff:192.168.1.1]/push",
    "http://fcm.googleapis.com/fcm/send/abc",
    // Public hosts that are not allowlisted Web Push services (owner rule, M4).
    "https://push.example.com/endpoint",
    "https://wns2-par02p.notify.windows.com/w/?token=x",
    "https://8.8.8.8/push",
    "https://fcm.googleapis.com.evil.example/push",
    "https://fcm.googleapis.com:8443/fcm/send/abc",
  ])("rejects SSRF-prone or non-allowlisted endpoint %s with 400 and stores nothing", async (endpoint) => {
    await expectApiError(await post({ subscription: subscription(endpoint) }), 400, "validation_error");
    expect((await getPool().query("SELECT count(*)::int AS n FROM push_subscriptions")).rows[0].n).toBe(0);
  });

  it.each([
    ["reminderHour 24", { subscription: subscription("https://fcm.googleapis.com/x"), reminderHour: 24 }],
    ["missing keys", { subscription: { endpoint: "https://fcm.googleapis.com/x" } }],
    ["extra key", { subscription: subscription("https://fcm.googleapis.com/x"), userId: OTHER_USER }],
  ])("rejects %s with 400", async (_label, json) => {
    await expectApiError(await post(json), 400, "validation_error");
  });
});

describe("app/api/[...slug] catch-all", () => {
  it("authenticated unknown path → 404 JSON ApiError", async () => {
    const res = await catchAllGet(await cookieRequest("/api/does-not-exist"));
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    await expectApiError(res, 404, "not_found");

    const nested = await catchAllDelete(
      await cookieRequest("/api/logs/2026-12-01/extra", { method: "DELETE" }),
    );
    await expectApiError(nested, 404, "not_found");
  });

  it("unauthenticated → 401 (the path's existence is not revealed)", async () => {
    await expectApiError(await catchAllGet(anonRequest("/api/x")), 401, "unauthorized");
    await expectApiError(
      await catchAllPost(anonRequest("/api/x", { method: "POST", json: {} })),
      401,
      "unauthorized",
    );
  });

  it("a cookie write without Origin → 403 before the 404", async () => {
    const res = await catchAllPost(
      await cookieRequest("/api/x", { method: "POST", json: {}, headers: { origin: null } }),
    );
    await expectApiError(res, 403, "forbidden");
  });
});
