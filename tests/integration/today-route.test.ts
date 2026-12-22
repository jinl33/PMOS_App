import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as today } from "@/app/api/today/route";
import { closePool } from "@/db";
import { addDays } from "@/lib/domain/dates";
import { TodayResponseSchema } from "@/lib/domain/types";
import { todayInTimeZone } from "@/lib/server/clock";
import {
  cookieRequest,
  expectApiError,
  insertLog,
  insertRegimen,
  OTHER_USER,
  resetDb,
  seedScenario,
  stubIntegrationEnv,
  USER,
} from "./helpers";

const DAY = "2026-12-01";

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

async function getToday(query = "") {
  const res = await today(await cookieRequest(`/api/today${query}`));
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  return TodayResponseSchema.parse(await res.json());
}

describe("GET /api/today", () => {
  it("transition-60 data → Day 60 from the pill_stop anchor, Batch #2 header label", async () => {
    await seedScenario(USER, "transition-60", DAY);
    const body = await getToday(`?date=${DAY}`);
    expect(body.date).toBe(DAY);
    expect(body.log).toBeNull(); // the scenario leaves "today" empty
    expect(body.amenorrheaState).toEqual({
      today: DAY,
      anchorType: "pill_stop",
      anchorDate: addDays(DAY, -60),
      daysWithoutNaturalBleed: 60,
      guardrailLevel: "none",
      countSuppressedReason: null,
    });
    expect(body.headerRegimenLabel).toBe("한약 Batch #2");
    expect(body.activeRegimens.map((r) => r.label).sort()).toEqual(["Inositol", "한약 Batch #2"]);
  });

  it("guardrail-92 data → Day 92, obgyn_check_nudge", async () => {
    await seedScenario(USER, "guardrail-92", DAY);
    const body = await getToday(`?date=${DAY}`);
    expect(body.amenorrheaState).toMatchObject({ daysWithoutNaturalBleed: 92, guardrailLevel: "obgyn_check_nudge" });
  });

  it("returns the day's log when one exists", async () => {
    await seedScenario(USER, "transition-60", DAY);
    const body = await getToday(`?date=${addDays(DAY, -1)}`);
    expect(body.log?.logDate).toBe(addDays(DAY, -1));
    expect(body.amenorrheaState.daysWithoutNaturalBleed).toBe(59);
  });

  it("an active pill regimen suppresses the count; the header falls back to the pill label", async () => {
    await insertRegimen(USER, {
      type: "western_med",
      label: "Oral Contraceptive",
      startedAt: "2025-01-01",
      endedAt: null,
      isBaselinePillStop: true,
    });
    await insertLog(USER, "2026-11-30", { cycleSignal: "withdrawal_bleed" });
    const body = await getToday(`?date=${DAY}`);
    expect(body.amenorrheaState).toEqual({
      today: DAY,
      anchorType: null,
      anchorDate: null,
      daysWithoutNaturalBleed: null,
      guardrailLevel: "none",
      countSuppressedReason: "active_pill_regimen",
    });
    expect(body.headerRegimenLabel).toBe("Oral Contraceptive");
  });

  it("no data → null anchor, null header label, empty regimens", async () => {
    const body = await getToday(`?date=${DAY}`);
    expect(body).toEqual({
      date: DAY,
      log: null,
      activeRegimens: [],
      amenorrheaState: {
        today: DAY,
        anchorType: null,
        anchorDate: null,
        daysWithoutNaturalBleed: null,
        guardrailLevel: "none",
        countSuppressedReason: null,
      },
      headerRegimenLabel: null,
    });
  });

  it("ignores logs and regimens dated after ?date", async () => {
    await insertLog(USER, "2026-11-01", { cycleSignal: "natural_period" });
    await insertLog(USER, "2026-12-05", { cycleSignal: "natural_period" });
    await insertRegimen(USER, { label: "Future batch", startedAt: "2026-12-10" });
    const body = await getToday(`?date=${DAY}`);
    expect(body.amenorrheaState).toMatchObject({ anchorType: "natural_period", anchorDate: "2026-11-01", daysWithoutNaturalBleed: 30 });
    expect(body.activeRegimens).toEqual([]);
    expect(body.headerRegimenLabel).toBeNull();
  });

  it("defaults ?date to today in APP_TIMEZONE", async () => {
    const body = await getToday();
    expect(body.date).toBe(todayInTimeZone("Asia/Seoul"));
  });

  it("rejects an invalid ?date with 400", async () => {
    for (const query of ["?date=9999-99-99", "?date=2026-02-30", "?date="]) {
      await expectApiError(await today(await cookieRequest(`/api/today${query}`)), 400, "validation_error");
    }
  });

  it("never mixes in another user's data", async () => {
    await insertRegimen(OTHER_USER, { label: "Other batch", startedAt: "2026-01-01" });
    await insertLog(OTHER_USER, DAY, { cycleSignal: "natural_period", hanYakDoses: 2 });
    const body = await getToday(`?date=${DAY}`);
    expect(body.log).toBeNull();
    expect(body.activeRegimens).toEqual([]);
    expect(body.amenorrheaState.anchorType).toBeNull();
    expect(body.headerRegimenLabel).toBeNull();
  });
});
