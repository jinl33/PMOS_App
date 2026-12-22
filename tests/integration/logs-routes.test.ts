import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getLogs } from "@/app/api/logs/route";
import { PUT as putLog } from "@/app/api/logs/[date]/route";
import { POST as quick } from "@/app/api/logs/quick/route";
import { closePool, getPool } from "@/db";
import {
  DailyLogResponseSchema,
  DailyLogSchema,
  LogsRangeResponseSchema,
  QuickActionResponseSchema,
  RAW_NOTE_STORED_MAX_CHARS,
  type DailyLog,
} from "@/lib/domain/types";
import { todayInTimeZone } from "@/lib/server/clock";
import {
  bearerRequest,
  cookieRequest,
  ctx,
  expectApiError,
  insertLog,
  OTHER_USER,
  resetDb,
  rowCount,
  stubIntegrationEnv,
  USER,
} from "./helpers";

const DATE = "2026-11-20";

beforeEach(async () => {
  stubIntegrationEnv();
  await resetDb();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
afterAll(async () => {
  await closePool();
});

async function put(date: string, json: unknown, via: "cookie" | "bearer" = "cookie"): Promise<Response> {
  const path = `/api/logs/${date}`;
  const request = via === "cookie" ? await cookieRequest(path, { method: "PUT", json }) : bearerRequest(path, { method: "PUT", json });
  return putLog(request, ctx({ date }));
}

async function putOk(date: string, json: unknown, via: "cookie" | "bearer" = "cookie"): Promise<DailyLog> {
  const res = await put(date, json, via);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  return DailyLogResponseSchema.parse(await res.json()).log;
}

describe("PUT /api/logs/:date", () => {
  it("creates the row on first write (cycle_signal defaults to 'none'); DTO passes DailyLogSchema", async () => {
    const log = await putOk(DATE, { energyLevel: 2 });
    expect(DailyLogSchema.safeParse(log).success).toBe(true);
    expect(log).toMatchObject({
      logDate: DATE,
      hanYakDoses: null,
      cycleSignal: "none",
      energyLevel: 2,
      bodySignals: {},
      supplementsTaken: [],
      rawNote: null,
      llmParsedJson: null,
      userVerified: true,
    });
    expect(new Date(log.createdAt).toISOString()).toBe(log.createdAt);
    expect(await rowCount("daily_logs", USER)).toBe(1);
  });

  it("absent fields stay unchanged; present fields are absolute sets; null clears", async () => {
    await putOk(DATE, { hanYakDoses: 2, energyLevel: 3, cycleSignal: "cramps", rawNote: "아침 한약" });
    const afterPartial = await putOk(DATE, { energyLevel: 1 });
    expect(afterPartial).toMatchObject({ hanYakDoses: 2, energyLevel: 1, cycleSignal: "cramps", rawNote: "아침 한약" });

    const cleared = await putOk(DATE, { hanYakDoses: null, energyLevel: null, rawNote: null });
    expect(cleared).toMatchObject({ hanYakDoses: null, energyLevel: null, cycleSignal: "cramps", rawNote: null });

    const reset = await putOk(DATE, { cycleSignal: "none", userVerified: false });
    expect(reset).toMatchObject({ cycleSignal: "none", userVerified: false });
  });

  it("bodySignals merges per key: present overwrites, null deletes, absent keys untouched", async () => {
    await putOk(DATE, { bodySignals: { cold_hands_feet: true, digestion: "poor", sleep: "ok" } });
    const merged = await putOk(DATE, { bodySignals: { digestion: "good", bloating: false, sleep: null } });
    expect(merged.bodySignals).toEqual({ cold_hands_feet: true, digestion: "good", bloating: false });

    const untouched = await putOk(DATE, { energyLevel: 2 });
    expect(untouched.bodySignals).toEqual({ cold_hands_feet: true, digestion: "good", bloating: false });

    const allDeleted = await putOk(DATE, { bodySignals: { cold_hands_feet: null, digestion: null, bloating: null } });
    expect(allDeleted.bodySignals).toEqual({});
  });

  it("a null-only bodySignals patch on a new row stores {}", async () => {
    const log = await putOk(DATE, { bodySignals: { mood: null } });
    expect(log.bodySignals).toEqual({});
  });

  it("supplementsTaken replaces the whole array", async () => {
    await putOk(DATE, { supplementsTaken: ["Inositol", "Vitamin D"] });
    expect((await putOk(DATE, { supplementsTaken: ["Magnesium"] })).supplementsTaken).toEqual(["Magnesium"]);
    expect((await putOk(DATE, { supplementsTaken: [] })).supplementsTaken).toEqual([]);
  });

  it.each([0, 1, 2])("tapping %i overwrites a stored 3 (absolute write)", async (dose) => {
    await insertLog(USER, DATE, { hanYakDoses: 3 });
    expect((await putOk(DATE, { hanYakDoses: dose })).hanYakDoses).toBe(dose);
  });

  it("advances updated_at on every write, including an existing row", async () => {
    await insertLog(USER, DATE, { energyLevel: 1, updatedAt: "2020-01-01T00:00:00Z" });
    const before = (await getPool().query("SELECT created_at FROM daily_logs WHERE user_id = $1", [USER])).rows[0];
    const log = await putOk(DATE, { energyLevel: 1 });
    expect(Date.parse(log.updatedAt)).toBeGreaterThan(Date.parse("2020-01-01T00:00:00Z"));
    expect(log.createdAt).toBe((before.created_at as Date).toISOString());

    const again = await putOk(DATE, { energyLevel: 1 });
    expect(Date.parse(again.updatedAt)).toBeGreaterThanOrEqual(Date.parse(log.updatedAt));
  });

  it.each([
    ["impossible date", "9999-99-99"],
    ["Feb 30", "2026-02-30"],
    ["out of range year", "1899-12-31"],
    ["not a date", "yesterday"],
  ])("rejects %s in the path with 400", async (_label, date) => {
    await expectApiError(await put(date, { energyLevel: 2 }), 400, "validation_error");
    expect(await rowCount("daily_logs", USER)).toBe(0);
  });

  it.each([
    ["empty patch", {}],
    ["hanYakDoses 4", { hanYakDoses: 4 }],
    ["energyLevel 0", { energyLevel: 0 }],
    ["unknown field", { userId: OTHER_USER }],
    ["unknown bodySignals key", { bodySignals: { temperature: 37 } }],
    ["cycleSignal null", { cycleSignal: null }],
  ])("rejects an invalid body (%s) with 400", async (_label, json) => {
    await expectApiError(await put(DATE, json), 400, "validation_error");
  });

  it("rejects a non-JSON body with 415", async () => {
    const request = await cookieRequest(`/api/logs/${DATE}`, {
      method: "PUT",
      body: "energyLevel=2",
      contentType: "application/x-www-form-urlencoded",
    });
    await expectApiError(await putLog(request, ctx({ date: DATE })), 415, "validation_error");
  });

  it("accepts the Shortcut bearer without Origin", async () => {
    const log = await putOk(DATE, { hanYakDoses: 1 }, "bearer");
    expect(log.hanYakDoses).toBe(1);
  });

  it("rawNote: accepts RAW_NOTE_STORED_MAX_CHARS (16000) and rejects 16001 with nothing written", async () => {
    expect(RAW_NOTE_STORED_MAX_CHARS).toBe(16000);
    const atCap = "가".repeat(RAW_NOTE_STORED_MAX_CHARS);
    const log = await putOk(DATE, { rawNote: atCap });
    expect(log.rawNote).toBe(atCap);

    const other = "2026-11-21";
    await expectApiError(await put(other, { rawNote: `${atCap}가` }), 400, "validation_error");
    await expectApiError(await put(DATE, { rawNote: `${atCap}가` }), 400, "validation_error");
    const { rows } = await getPool().query<{ log_date: string; n: number }>(
      "SELECT log_date, char_length(raw_note)::int AS n FROM daily_logs WHERE user_id = $1 ORDER BY log_date",
      [USER],
    );
    expect(rows).toEqual([{ log_date: DATE, n: RAW_NOTE_STORED_MAX_CHARS }]);
  });

  it("never touches another user's row for the same date", async () => {
    await insertLog(OTHER_USER, DATE, { hanYakDoses: 3, energyLevel: 1 });
    const log = await putOk(DATE, { energyLevel: 3 });
    expect(log).toMatchObject({ energyLevel: 3, hanYakDoses: null });
    const other = await getPool().query("SELECT han_yak_doses, energy_level FROM daily_logs WHERE user_id = $1", [OTHER_USER]);
    expect(other.rows[0]).toEqual({ han_yak_doses: 3, energy_level: 1 });
  });
});

describe("POST /api/logs/quick", () => {
  const quickBearer = () => quick(bearerRequest("/api/logs/quick", { method: "POST", json: { action: "increment_han_yak" } }));

  it("increments today's (APP_TIMEZONE) dose null → 1 → 2 → 3 → 3 (capped)", async () => {
    const today = todayInTimeZone("Asia/Seoul");
    const seen: Array<[number | null, boolean]> = [];
    for (let i = 0; i < 4; i++) {
      const res = await quickBearer();
      expect(res.status).toBe(200);
      const body = QuickActionResponseSchema.parse(await res.json());
      expect(body.logDate).toBe(today);
      expect(body.log.logDate).toBe(today);
      seen.push([body.log.hanYakDoses, body.capped]);
    }
    expect(seen).toEqual([
      [1, false],
      [2, false],
      [3, false],
      [3, true],
    ]);
  });

  it("works with a same-origin cookie too, and keeps other fields of an existing row", async () => {
    const today = todayInTimeZone("Asia/Seoul");
    await insertLog(USER, today, { energyLevel: 2, cycleSignal: "spotting", hanYakDoses: null });
    const res = await quick(await cookieRequest("/api/logs/quick", { method: "POST", json: { action: "increment_han_yak" } }));
    expect(res.status).toBe(200);
    const body = QuickActionResponseSchema.parse(await res.json());
    expect(body).toMatchObject({ capped: false, log: { hanYakDoses: 1, energyLevel: 2, cycleSignal: "spotting" } });
  });

  it("10 concurrent calls on a fresh day end at exactly 3, with at least 7 capped responses", async () => {
    const today = todayInTimeZone("Asia/Seoul");
    const responses = await Promise.all(Array.from({ length: 10 }, () => quickBearer()));
    const bodies = await Promise.all(
      responses.map(async (res) => {
        expect(res.status).toBe(200);
        return QuickActionResponseSchema.parse(await res.json());
      }),
    );
    expect(bodies.filter((b) => b.capped)).toHaveLength(7);
    expect(bodies.filter((b) => !b.capped).map((b) => b.log.hanYakDoses).sort()).toEqual([1, 2, 3]);
    const { rows } = await getPool().query("SELECT han_yak_doses FROM daily_logs WHERE user_id = $1 AND log_date = $2", [
      USER,
      today,
    ]);
    expect(rows).toEqual([{ han_yak_doses: 3 }]);
  });

  it("advances updated_at when it increments", async () => {
    const today = todayInTimeZone("Asia/Seoul");
    await insertLog(USER, today, { hanYakDoses: 1, updatedAt: "2020-01-01T00:00:00Z" });
    const body = QuickActionResponseSchema.parse(await (await quickBearer()).json());
    expect(body.log.hanYakDoses).toBe(2);
    expect(Date.parse(body.log.updatedAt)).toBeGreaterThan(Date.parse("2020-01-01T00:00:00Z"));
  });

  it.each([
    ["unknown action", { action: "decrement_han_yak" }],
    ["extra key", { action: "increment_han_yak", logDate: "2026-01-01" }],
    ["empty object", {}],
  ])("rejects %s with 400", async (_label, json) => {
    await expectApiError(await quick(bearerRequest("/api/logs/quick", { method: "POST", json })), 400, "validation_error");
    expect(await rowCount("daily_logs", USER)).toBe(0);
  });

  it("rejects a form-encoded Shortcut body with 415", async () => {
    const res = await quick(
      bearerRequest("/api/logs/quick", { method: "POST", body: "action=increment_han_yak", contentType: "application/x-www-form-urlencoded" }),
    );
    await expectApiError(res, 415, "validation_error");
  });
});

describe("GET /api/logs?from=&to=", () => {
  const range = async (query: string) => getLogs(await cookieRequest(`/api/logs${query}`));

  it("returns the user's logs in [from, to] ascending, validated by LogsRangeResponseSchema", async () => {
    for (const date of ["2026-11-03", "2026-11-01", "2026-11-02", "2026-10-31", "2026-11-04"]) {
      await insertLog(USER, date, { energyLevel: 2 });
    }
    await insertLog(OTHER_USER, "2026-11-02", { energyLevel: 1 });
    const res = await range("?from=2026-11-01&to=2026-11-03");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = LogsRangeResponseSchema.parse(await res.json());
    expect(body.from).toBe("2026-11-01");
    expect(body.to).toBe("2026-11-03");
    expect(body.logs.map((l) => [l.logDate, l.energyLevel])).toEqual([
      ["2026-11-01", 2],
      ["2026-11-02", 2],
      ["2026-11-03", 2],
    ]);
  });

  it("accepts a single-day range and an exactly 366-day range", async () => {
    expect((await range("?from=2026-11-01&to=2026-11-01")).status).toBe(200);
    expect((await range("?from=2024-01-01&to=2024-12-31")).status).toBe(200); // leap year: 366 days
  });

  it.each([
    ["from > to", "?from=2026-11-05&to=2026-11-01"],
    ["span 367 days", "?from=2025-01-01&to=2026-01-02"],
    ["missing to", "?from=2026-11-01"],
    ["missing both", ""],
    ["invalid from", "?from=2026-13-01&to=2026-12-01"],
    ["empty to", "?from=2026-11-01&to="],
  ])("rejects %s with 400", async (_label, query) => {
    await expectApiError(await range(query), 400, "validation_error");
  });
});
