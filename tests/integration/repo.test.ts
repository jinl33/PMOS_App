/**
 * Repository layer against the real DB: DTOs pass their zod schemas, userId
 * scoping, and tolerant JSONB mapping.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, getPool } from "@/db";
import { buildScenario } from "@/db/scenarios";
import { computeWindowStats } from "@/lib/domain/stats";
import { BriefSchema, DailyLogSchema, RegimenSchema, WindowStatsSchema, type ParsedNote } from "@/lib/domain/types";
import {
  exportAll,
  getLog,
  getRegimen,
  incrementHanYak,
  listAllBriefs,
  listLogsInRange,
  listLogsUpTo,
  listRegimens,
  patchRegimen,
  toBodySignals,
  upsertLogPatch,
  upsertPushSubscription,
} from "@/lib/server/repo";
import { insertBrief, insertLog, insertRegimen, OTHER_USER, resetDb, seedScenario, USER } from "./helpers";

beforeEach(async () => {
  await resetDb();
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await closePool();
});

describe("mappers: every DTO passes its zod schema", () => {
  it("seeded transition-60 logs and regimens map to valid DailyLog / Regimen DTOs", async () => {
    const DAY = "2026-12-01";
    const scenario = await seedScenario(USER, "transition-60", DAY);
    const logs = await listLogsUpTo(USER, DAY);
    const regimens = await listRegimens(USER);
    expect(logs).toHaveLength(scenario.logs.length);
    expect(regimens).toHaveLength(scenario.regimens.length);
    for (const log of logs) expect(DailyLogSchema.safeParse(log).success).toBe(true);
    for (const regimen of regimens) expect(RegimenSchema.safeParse(regimen).success).toBe(true);
    // TIMESTAMPTZ → ISO string; DATE stays YYYY-MM-DD.
    expect(logs[0].createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(logs[0].logDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("brief rows map to valid Brief DTOs (input_digest is not exposed)", async () => {
    const DAY = "2026-12-01";
    await seedScenario(USER, "transition-60", DAY);
    const stats = computeWindowStats({
      dateFrom: "2026-11-24",
      dateTo: "2026-11-30",
      logs: await listLogsUpTo(USER, "2026-11-30"),
      regimens: await listRegimens(USER),
    });
    await insertBrief(USER, stats, "2026-11-24", "2026-11-30");
    await getPool().query("UPDATE generated_briefs SET input_digest = 'abc123'");
    const briefs = await listAllBriefs(USER);
    expect(briefs).toHaveLength(1);
    expect(BriefSchema.safeParse(briefs[0]).success).toBe(true);
    expect(briefs[0]).not.toHaveProperty("inputDigest");
    // The DTO is WindowStatsSchema output (schema defaults applied), exactly.
    expect(briefs[0].computedStats).toEqual(WindowStatsSchema.parse(stats));
  });

  it("nullable regimen columns coalesce: focus_tags NULL → [], is_baseline_pill_stop NULL → false", async () => {
    const id = await insertRegimen(USER, { label: "Legacy", startedAt: "2026-01-01", focusTags: null, isBaselinePillStop: null });
    const regimen = await getRegimen(USER, id);
    expect(regimen).toMatchObject({ focusTags: [], isBaselinePillStop: false });
    expect(RegimenSchema.safeParse(regimen).success).toBe(true);
  });

  it("llm_parsed_json: valid → ParsedNote; invalid → null (logged without values)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const parsed: ParsedNote = { han_yak_count: 1, han_yak_scope: "additional", body_signals: { bloating: true }, supplements_taken: [] };
    await insertLog(USER, "2026-11-01", { llmParsedJson: parsed });
    await insertLog(USER, "2026-11-02", { llmParsedJson: { garbage: "SECRET-VALUE" } });
    const [valid, invalid] = await listLogsInRange(USER, "2026-11-01", "2026-11-02");
    expect(valid.llmParsedJson).toMatchObject({ han_yak_count: 1, han_yak_scope: "additional" });
    expect(invalid.llmParsedJson).toBeNull();
    expect(DailyLogSchema.safeParse(invalid).success).toBe(true);
    expect(warn.mock.calls.flat().join(" ")).not.toContain("SECRET-VALUE");
  });

  it("body_signals with unknown or invalid keys keeps only the valid ones (logged by key name only)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await insertLog(USER, "2026-11-01", {
      bodySignals: { cold_hands_feet: true, digestion: "excellent", temperature: "SECRET-VALUE" },
    });
    const log = await getLog(USER, "2026-11-01");
    expect(log?.bodySignals).toEqual({ cold_hands_feet: true });
    expect(DailyLogSchema.safeParse(log).success).toBe(true);
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("digestion");
    expect(logged).not.toContain("SECRET-VALUE");
    expect(logged).not.toContain("temperature");
  });

  it("toBodySignals tolerates a non-object", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(toBodySignals(["x"])).toEqual({});
    expect(toBodySignals(null)).toEqual({});
  });
});

describe("repo scoping and semantics", () => {
  it("listLogsUpTo includes the date itself and excludes later dates", async () => {
    for (const d of ["2026-11-29", "2026-11-30", "2026-12-01"]) await insertLog(USER, d);
    expect((await listLogsUpTo(USER, "2026-11-30")).map((l) => l.logDate)).toEqual(["2026-11-29", "2026-11-30"]);
  });

  it("getRegimen / patchRegimen never reach another user's row", async () => {
    const otherId = await insertRegimen(OTHER_USER, { label: "Theirs", startedAt: "2026-01-01" });
    expect(await getRegimen(USER, otherId)).toBeNull();
    expect(await patchRegimen(USER, otherId, { label: "x" })).toMatchObject({ ok: false, code: "not_found" });
  });

  it("upsertLogPatch + incrementHanYak scope by user", async () => {
    await insertLog(OTHER_USER, "2026-12-01", { hanYakDoses: 3 });
    expect((await incrementHanYak(USER, "2026-12-01")).log.hanYakDoses).toBe(1);
    expect((await upsertLogPatch(USER, "2026-12-01", { energyLevel: 2 })).hanYakDoses).toBe(1);
    const { rows } = await getPool().query("SELECT han_yak_doses FROM daily_logs WHERE user_id = $1", [OTHER_USER]);
    expect(rows).toEqual([{ han_yak_doses: 3 }]);
  });

  it("upsertPushSubscription → conflict for an endpoint owned by another user", async () => {
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/z", keys: { p256dh: "p", auth: "a" } };
    expect(await upsertPushSubscription(OTHER_USER, sub)).toEqual({ ok: true, value: undefined });
    expect(await upsertPushSubscription(USER, sub)).toMatchObject({ ok: false, code: "conflict" });
  });

  it("exportAll is scoped and never includes push subscriptions", async () => {
    await seedScenario(OTHER_USER, "transition-60", "2026-12-01");
    await upsertPushSubscription(USER, { endpoint: "https://fcm.googleapis.com/q", keys: { p256dh: "p", auth: "a" } });
    const data = await exportAll(USER, new Date("2026-12-01T00:00:00Z"));
    expect(data).toEqual({ schemaVersion: 1, exportedAt: "2026-12-01T00:00:00.000Z", regimens: [], dailyLogs: [], briefs: [] });
    expect(buildScenario("transition-60", "2026-12-01").logs.length).toBeGreaterThan(0);
  });
});
