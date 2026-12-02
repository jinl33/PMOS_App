import { describe, expect, it } from "vitest";
import {
  buildScenario,
  mulberry32,
  SCENARIO_NAMES,
  SYNTHETIC_CLINIC_NAME,
  SYNTHETIC_PHONE,
  type Scenario,
} from "@/db/scenarios";
import { BodySignalsSchema } from "@/lib/domain/types";
import { addDays } from "@/lib/server/dates";

const TODAY = "2026-12-01";

const EXPECTED = {
  "transition-60": { day: 60, batch1: [55, 26], batch2Start: 25 },
  "guardrail-92": { day: 92, batch1: [85, 40], batch2Start: 39 },
} as const;

/** Scenario content with every calendar date removed (dates shift with `today`). */
function stripDates(s: Scenario) {
  return {
    regimens: s.regimens.map((r) => ({ ...r, startedAt: null, endedAt: r.endedAt === null ? null : "ended" })),
    logs: s.logs.map((l) => ({ ...l, logDate: null })),
  };
}

describe("mulberry32", () => {
  it("is deterministic and in [0, 1)", () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const values = Array.from({ length: 1000 }, () => a());
    expect(values).toEqual(Array.from({ length: 1000 }, () => b()));
    expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
  });
});

describe.each(SCENARIO_NAMES)("seed scenario %s", (name) => {
  const s = buildScenario(name, TODAY);
  const exp = EXPECTED[name];
  const ago = (n: number) => addDays(TODAY, -n);

  it("anchors on the pill stop at the expected Day N", () => {
    expect(s.expectedAnchor).toEqual({ type: "pill_stop", date: ago(exp.day), day: exp.day });
    const pill = s.regimens.filter((r) => r.isBaselinePillStop);
    expect(pill).toHaveLength(1);
    expect(pill[0]).toMatchObject({ type: "western_med", endedAt: ago(exp.day) });
    expect(s.logs.some((l) => l.cycleSignal === "natural_period" || l.cycleSignal === "withdrawal_bleed")).toBe(false);
  });

  it("has the documented regimens", () => {
    const [b1, b2] = s.regimens.filter((r) => r.type === "han_yak");
    expect(b1).toMatchObject({
      label: "한약 Batch #1",
      clinicName: SYNTHETIC_CLINIC_NAME,
      focusTags: ["circulation", "warmth"],
      startedAt: ago(exp.batch1[0]),
      endedAt: ago(exp.batch1[1]),
    });
    expect(b2).toMatchObject({
      label: "한약 Batch #2",
      clinicName: SYNTHETIC_CLINIC_NAME,
      focusTags: ["warmth", "digestion"],
      startedAt: ago(exp.batch2Start),
      endedAt: null,
    });
    expect(s.regimens.find((r) => r.type === "supplement")).toMatchObject({ label: "Inositol", endedAt: null });
  });

  it("logs ~70% of today−N … today−1 and leaves today empty", () => {
    const dates = s.logs.map((l) => l.logDate);
    expect(new Set(dates).size).toBe(dates.length);
    expect(dates).toEqual([...dates].sort());
    expect(dates.every((d) => d >= ago(exp.day) && d <= ago(1))).toBe(true);
    expect(dates).not.toContain(TODAY);
    const ratio = dates.length / exp.day;
    expect(ratio).toBeGreaterThanOrEqual(0.65);
    expect(ratio).toBeLessThanOrEqual(0.75);
  });

  it("has many partial logs", () => {
    const hanYakOnly = s.logs.filter(
      (l) => l.hanYakDoses !== null && l.energyLevel === null && Object.keys(l.bodySignals).length === 0,
    );
    const energyOnly = s.logs.filter(
      (l) => l.energyLevel !== null && l.hanYakDoses === null && Object.keys(l.bodySignals).length === 0,
    );
    expect(hanYakOnly.length).toBeGreaterThanOrEqual(3);
    expect(energyOnly.length).toBeGreaterThanOrEqual(3);
  });

  it("records han_yak doses only inside batch dates: mostly 1–2, a few 0, exactly one 3", () => {
    const inBatch = (d: string) =>
      (d >= ago(exp.batch1[0]) && d <= ago(exp.batch1[1])) || d >= ago(exp.batch2Start);
    const dosed = s.logs.filter((l) => l.hanYakDoses !== null);
    expect(dosed.every((l) => inBatch(l.logDate))).toBe(true);
    const count = (n: number) => dosed.filter((l) => l.hanYakDoses === n).length;
    expect(count(3)).toBe(1);
    expect(count(0)).toBeGreaterThanOrEqual(1);
    expect(count(1) + count(2)).toBeGreaterThan(dosed.length * 0.75);
  });

  it("has exactly 3 cramps/spotting days (2 cramps, 1 spotting)", () => {
    const events = s.logs.filter((l) => l.cycleSignal === "cramps" || l.cycleSignal === "spotting");
    expect(events).toHaveLength(3);
    expect(events.filter((l) => l.cycleSignal === "cramps")).toHaveLength(2);
    expect(events.filter((l) => l.cycleSignal === "spotting")).toHaveLength(1);
  });

  it("uses only allowed body_signals keys", () => {
    for (const log of s.logs) expect(BodySignalsSchema.safeParse(log.bodySignals).success).toBe(true);
  });

  it("shows a gentle warmth trend during Batch #2", () => {
    const rate = (logs: Scenario["logs"]) => {
      const marked = logs.filter((l) => l.bodySignals.cold_hands_feet !== undefined);
      return marked.filter((l) => l.bodySignals.cold_hands_feet).length / Math.max(1, marked.length);
    };
    const before = s.logs.filter((l) => l.logDate < ago(exp.batch2Start));
    const lateBatch2 = s.logs.filter((l) => l.logDate >= ago(Math.floor(exp.batch2Start / 2)));
    expect(rate(lateBatch2)).toBeLessThan(rate(before));
  });

  it("sets supplements only on some days", () => {
    const withSupps = s.logs.filter((l) => l.supplementsTaken.length > 0);
    expect(withSupps.length).toBeGreaterThan(0);
    expect(withSupps.length).toBeLessThan(s.logs.length / 2);
    const allowed = new Set(["Inositol", "Vitamin D", "Magnesium"]);
    expect(withSupps.every((l) => l.supplementsTaken.every((x) => allowed.has(x)))).toBe(true);
  });

  it("has ~8 notes with exactly one clinic mention and exactly one fake phone", () => {
    const notes = s.logs.map((l) => l.rawNote).filter((n): n is string => n !== null);
    expect(notes).toHaveLength(8);
    expect(notes.filter((n) => n.includes(SYNTHETIC_CLINIC_NAME))).toHaveLength(1);
    expect(notes.filter((n) => n.includes(SYNTHETIC_PHONE))).toHaveLength(1);
    expect(SYNTHETIC_PHONE).toBe("010-0000-0000");
    expect(SYNTHETIC_CLINIC_NAME).toBe("가상테스트한의원");
  });

  it("is reproducible apart from the date shift", () => {
    expect(buildScenario(name, TODAY)).toEqual(s);
    const shifted = buildScenario(name, "2027-03-15");
    expect(stripDates(shifted)).toEqual(stripDates(s));
    expect(shifted.expectedAnchor.day).toBe(exp.day);
  });
});
