import { describe, expect, it } from "vitest";
import { buildScenario, mulberry32, SCENARIO_NAMES } from "@/db/scenarios";
import { computeAmenorrheaState, guardrailLevelFor, isActivePillRegimen } from "@/lib/domain/amenorrhea";
import { addDays } from "@/lib/domain/dates";
import {
  AmenorrheaStateSchema,
  GUARDRAIL_OBGYN_DAYS,
  GUARDRAIL_SOFT_INFO_DAYS,
  type AmenorrheaInput,
  type AmenorrheaState,
  type CycleSignal,
  type IsoDate,
} from "@/lib/domain/types";

const TODAY = "2026-12-01";
const ago = (n: number) => addDays(TODAY, -n);

type LogIn = AmenorrheaInput["logs"][number];
type RegimenIn = AmenorrheaInput["regimens"][number];

const log = (logDate: IsoDate, cycleSignal: CycleSignal = "none"): LogIn => ({ logDate, cycleSignal });
const regimen = (startedAt: IsoDate, endedAt: IsoDate | null, isBaselinePillStop = false): RegimenIn => ({
  startedAt,
  endedAt,
  isBaselinePillStop,
});
/** A baseline pill-stop regimen that ended on `endedAt` (started long before). */
const pillStop = (endedAt: IsoDate | null): RegimenIn => regimen("2025-01-01", endedAt, true);

/** The full state while a baseline pill regimen is still active on TODAY (SPEC §4.1, Option A). */
const SUPPRESSED: AmenorrheaState = {
  today: TODAY,
  anchorType: null,
  anchorDate: null,
  daysWithoutNaturalBleed: null,
  guardrailLevel: "none",
  countSuppressedReason: "active_pill_regimen",
};

/** Runs the engine and asserts the output always satisfies the locked schema. */
function run(logs: LogIn[], regimens: RegimenIn[] = [], today: IsoDate = TODAY): AmenorrheaState {
  const state = computeAmenorrheaState({ today, logs, regimens });
  expect(AmenorrheaStateSchema.parse(state)).toEqual(state);
  return state;
}

function shuffled<T>(items: readonly T[], seed: number): T[] {
  const rng = mulberry32(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe("guardrailLevelFor", () => {
  it.each([
    [null, "none"],
    [0, "none"],
    [1, "none"],
    [74, "none"],
    [75, "soft_info"],
    [89, "soft_info"],
    [90, "obgyn_check_nudge"],
    [91, "obgyn_check_nudge"],
    [400, "obgyn_check_nudge"],
  ] as const)("days %s → %s", (days, level) => {
    expect(guardrailLevelFor(days)).toBe(level);
  });

  it("uses the shared constants as the thresholds", () => {
    expect(guardrailLevelFor(GUARDRAIL_SOFT_INFO_DAYS - 1)).toBe("none");
    expect(guardrailLevelFor(GUARDRAIL_SOFT_INFO_DAYS)).toBe("soft_info");
    expect(guardrailLevelFor(GUARDRAIL_OBGYN_DAYS - 1)).toBe("soft_info");
    expect(guardrailLevelFor(GUARDRAIL_OBGYN_DAYS)).toBe("obgyn_check_nudge");
  });

  it.each([-1, 1.5, 89.9, Number.NaN, Number.POSITIVE_INFINITY])("rejects invalid day count %s", (days) => {
    expect(() => guardrailLevelFor(days)).toThrow(RangeError);
  });
});

describe("computeAmenorrheaState: day numbering and guardrail boundaries", () => {
  it.each([
    [0, "none"],
    [1, "none"],
    [74, "none"],
    [75, "soft_info"],
    [89, "soft_info"],
    [90, "obgyn_check_nudge"],
    [92, "obgyn_check_nudge"],
  ] as const)("natural_period %s days ago → %s", (days, level) => {
    expect(run([log(ago(days), "natural_period")])).toEqual({
      today: TODAY,
      anchorType: "natural_period",
      anchorDate: ago(days),
      daysWithoutNaturalBleed: days,
      guardrailLevel: level,
      countSuppressedReason: null,
    });
  });

  it("counts the anchor day itself as Day 0 for every anchor type", () => {
    expect(run([log(TODAY, "withdrawal_bleed")])).toMatchObject({ anchorType: "withdrawal_bleed", daysWithoutNaturalBleed: 0 });
    expect(run([], [pillStop(TODAY)])).toMatchObject({ anchorType: "pill_stop", daysWithoutNaturalBleed: 0 });
    expect(run([log(TODAY)])).toMatchObject({ anchorType: "tracking_start", daysWithoutNaturalBleed: 0 });
  });

  it("applies the same boundaries to pill_stop, withdrawal_bleed and tracking_start anchors", () => {
    expect(run([], [pillStop(ago(74))])).toMatchObject({ daysWithoutNaturalBleed: 74, guardrailLevel: "none", countSuppressedReason: null });
    expect(run([], [pillStop(ago(75))])).toMatchObject({ daysWithoutNaturalBleed: 75, guardrailLevel: "soft_info", countSuppressedReason: null });
    expect(run([log(ago(89), "withdrawal_bleed")])).toMatchObject({
      daysWithoutNaturalBleed: 89,
      guardrailLevel: "soft_info",
      countSuppressedReason: null,
    });
    expect(run([log(ago(90), "withdrawal_bleed")])).toMatchObject({
      daysWithoutNaturalBleed: 90,
      guardrailLevel: "obgyn_check_nudge",
      countSuppressedReason: null,
    });
    expect(run([log(ago(90), "spotting")])).toEqual({
      today: TODAY,
      anchorType: "tracking_start",
      anchorDate: ago(90),
      daysWithoutNaturalBleed: 90,
      guardrailLevel: "obgyn_check_nudge",
      countSuppressedReason: null,
    });
  });

  it("counts Feb 29 in a leap year", () => {
    // 2027-12-02 → 2028-03-01 spans Feb 29: 90 days. The same span a year earlier is 89.
    expect(run([log("2027-12-02", "natural_period")], [], "2028-03-01")).toMatchObject({
      daysWithoutNaturalBleed: 90,
      guardrailLevel: "obgyn_check_nudge",
      countSuppressedReason: null,
    });
    expect(run([log("2026-12-02", "natural_period")], [], "2027-03-01")).toMatchObject({
      daysWithoutNaturalBleed: 89,
      guardrailLevel: "soft_info",
      countSuppressedReason: null,
    });
    expect(run([], [pillStop("2028-02-29")], "2028-03-01")).toMatchObject({
      anchorDate: "2028-02-29",
      daysWithoutNaturalBleed: 1,
    });
  });
});

describe("computeAmenorrheaState: most-recent rule", () => {
  it("older natural_period + newer withdrawal_bleed → withdrawal_bleed", () => {
    expect(run([log(ago(50), "natural_period"), log(ago(20), "withdrawal_bleed")])).toMatchObject({
      anchorType: "withdrawal_bleed",
      anchorDate: ago(20),
      daysWithoutNaturalBleed: 20,
    });
  });

  it("older withdrawal_bleed + newer natural_period → natural_period", () => {
    expect(run([log(ago(50), "withdrawal_bleed"), log(ago(20), "natural_period")])).toMatchObject({
      anchorType: "natural_period",
      anchorDate: ago(20),
      daysWithoutNaturalBleed: 20,
    });
  });

  it("older natural_period + newer pill_stop → pill_stop", () => {
    expect(run([log(ago(100), "natural_period")], [pillStop(ago(60))])).toMatchObject({
      anchorType: "pill_stop",
      anchorDate: ago(60),
      daysWithoutNaturalBleed: 60,
      guardrailLevel: "none",
      countSuppressedReason: null,
    });
  });

  it("older pill_stop + newer natural_period → natural_period", () => {
    expect(run([log(ago(10), "natural_period")], [pillStop(ago(60))])).toMatchObject({
      anchorType: "natural_period",
      anchorDate: ago(10),
    });
  });

  it("pill_stop newer than both bleeds → pill_stop", () => {
    expect(
      run([log(ago(120), "natural_period"), log(ago(100), "withdrawal_bleed")], [pillStop(ago(95))]),
    ).toMatchObject({ anchorType: "pill_stop", anchorDate: ago(95), daysWithoutNaturalBleed: 95, guardrailLevel: "obgyn_check_nudge", countSuppressedReason: null });
  });

  it("withdrawal_bleed newer than both others → withdrawal_bleed", () => {
    expect(
      run([log(ago(120), "natural_period"), log(ago(30), "withdrawal_bleed")], [pillStop(ago(95))]),
    ).toMatchObject({ anchorType: "withdrawal_bleed", anchorDate: ago(30) });
  });

  it("the latest of several natural_period logs counts", () => {
    expect(
      run([log(ago(80), "natural_period"), log(ago(12), "natural_period"), log(ago(45), "natural_period")]),
    ).toMatchObject({ anchorType: "natural_period", anchorDate: ago(12), daysWithoutNaturalBleed: 12 });
  });

  it("the latest of several withdrawal_bleed logs counts", () => {
    expect(run([log(ago(5), "withdrawal_bleed"), log(ago(40), "withdrawal_bleed")])).toMatchObject({
      anchorType: "withdrawal_bleed",
      anchorDate: ago(5),
    });
  });

  it("the latest endedAt among several pill-stop regimens counts", () => {
    expect(run([], [pillStop(ago(200)), pillStop(ago(70)), pillStop(ago(150))])).toMatchObject({
      anchorType: "pill_stop",
      anchorDate: ago(70),
      daysWithoutNaturalBleed: 70,
    });
  });

  it("spotting and cramps are never anchor candidates", () => {
    expect(run([log(ago(30), "natural_period"), log(ago(3), "spotting"), log(ago(2), "cramps")])).toMatchObject({
      anchorType: "natural_period",
      anchorDate: ago(30),
    });
  });
});

describe("computeAmenorrheaState: same-date tie-breaks", () => {
  const d = ago(40);

  // daily_logs holds one row per date, so a natural_period/withdrawal_bleed tie
  // needs two rows on one date; the engine still resolves it deterministically.
  it("natural_period beats withdrawal_bleed (either input order)", () => {
    for (const logs of [
      [log(d, "withdrawal_bleed"), log(d, "natural_period")],
      [log(d, "natural_period"), log(d, "withdrawal_bleed")],
    ]) {
      expect(run(logs)).toEqual({
        today: TODAY,
        anchorType: "natural_period",
        anchorDate: d,
        daysWithoutNaturalBleed: 40,
        guardrailLevel: "none",
        countSuppressedReason: null,
      });
    }
  });

  it("natural_period beats pill_stop", () => {
    expect(run([log(d, "natural_period")], [pillStop(d)])).toMatchObject({ anchorType: "natural_period", anchorDate: d });
  });

  it("withdrawal_bleed beats pill_stop", () => {
    expect(run([log(d, "withdrawal_bleed")], [pillStop(d)])).toMatchObject({
      anchorType: "withdrawal_bleed",
      anchorDate: d,
    });
  });

  it("all three on one date → natural_period, in any input order", () => {
    const logs = [log(d, "withdrawal_bleed"), log(d, "natural_period")];
    for (let seed = 1; seed <= 6; seed++) {
      expect(run(shuffled(logs, seed), shuffled([pillStop(d), regimen(ago(90), null)], seed))).toEqual({
        today: TODAY,
        anchorType: "natural_period",
        anchorDate: d,
        daysWithoutNaturalBleed: 40,
        guardrailLevel: "none",
        countSuppressedReason: null,
      });
    }
  });

  it("a tie on an older date never beats a strictly newer candidate", () => {
    expect(run([log(d, "natural_period")], [pillStop(d), pillStop(addDays(d, 1))])).toMatchObject({
      anchorType: "pill_stop",
      anchorDate: addDays(d, 1),
    });
  });
});

describe("computeAmenorrheaState: future-dated entries are ignored", () => {
  const tomorrow = addDays(TODAY, 1);

  it("a future natural_period does not override an older withdrawal_bleed", () => {
    expect(run([log(ago(10), "withdrawal_bleed"), log(tomorrow, "natural_period")])).toMatchObject({
      anchorType: "withdrawal_bleed",
      anchorDate: ago(10),
    });
  });

  it("a future withdrawal_bleed does not override an older natural_period", () => {
    expect(run([log(ago(10), "natural_period"), log(addDays(TODAY, 30), "withdrawal_bleed")])).toMatchObject({
      anchorType: "natural_period",
      anchorDate: ago(10),
    });
  });

  it("a pill stop that ends in the future is not a candidate", () => {
    // Starts and ends in the future: neither active nor a pill_stop candidate.
    expect(run([log(ago(10), "natural_period")], [regimen(tomorrow, addDays(TODAY, 30), true)])).toMatchObject({
      anchorType: "natural_period",
      anchorDate: ago(10),
      countSuppressedReason: null,
    });
    // Started in the past, ends in the future: the pill is still active, so the
    // count is suppressed (Option A; before it was natural_period / tracking_start Day 400).
    expect(run([log(ago(10), "natural_period")], [pillStop(tomorrow)])).toEqual(SUPPRESSED);
    expect(run([], [regimen(ago(400), tomorrow, true)])).toEqual(SUPPRESSED);
  });

  it("future logs and regimen starts are ignored for tracking_start", () => {
    expect(run([log(ago(5)), log(tomorrow)], [regimen(tomorrow, null)])).toMatchObject({
      anchorType: "tracking_start",
      anchorDate: ago(5),
    });
    expect(run([log(tomorrow, "natural_period")], [regimen(ago(30), null)])).toMatchObject({
      anchorType: "tracking_start",
      anchorDate: ago(30),
    });
  });

  it("only future data → no anchor", () => {
    expect(
      run(
        [log(tomorrow, "natural_period"), log(addDays(TODAY, 2), "withdrawal_bleed")],
        [regimen(tomorrow, null), regimen(tomorrow, addDays(TODAY, 2), true)],
      ),
    ).toEqual({
      today: TODAY,
      anchorType: null,
      anchorDate: null,
      daysWithoutNaturalBleed: null,
      guardrailLevel: "none",
      countSuppressedReason: null,
    });
  });

  it("an entry dated exactly today is not 'future'", () => {
    expect(run([log(TODAY, "natural_period")], [pillStop(ago(3))])).toMatchObject({
      anchorType: "natural_period",
      anchorDate: TODAY,
      daysWithoutNaturalBleed: 0,
    });
  });
});

describe("computeAmenorrheaState: pill-stop regimen filters", () => {
  it("never uses a pill-stop regimen with endedAt null as a pill_stop anchor", () => {
    // Not started yet: not active, not a candidate → tracking_start from the log.
    expect(run([log(ago(20))], [regimen(addDays(TODAY, 1), null, true)])).toEqual({
      today: TODAY,
      anchorType: "tracking_start",
      anchorDate: ago(20),
      daysWithoutNaturalBleed: 20,
      guardrailLevel: "none",
      countSuppressedReason: null,
    });
    // Started and still running: suppressed (Option A; before it was tracking_start Day 300).
    expect(run([log(ago(20))], [regimen(ago(300), null, true)])).toEqual(SUPPRESSED);
  });

  it("ignores an ended regimen that is not the baseline pill stop", () => {
    expect(run([log(ago(20))], [regimen(ago(300), ago(60), false)])).toMatchObject({
      anchorType: "tracking_start",
      anchorDate: ago(300),
      daysWithoutNaturalBleed: 300,
    });
  });
});

describe("computeAmenorrheaState: tracking_start fallback", () => {
  it("uses the earliest regimen start when it precedes every log", () => {
    expect(run([log(ago(30)), log(ago(10), "cramps")], [regimen(ago(20), null), regimen(ago(45), ago(40))])).toEqual({
      today: TODAY,
      anchorType: "tracking_start",
      anchorDate: ago(45),
      daysWithoutNaturalBleed: 45,
      guardrailLevel: "none",
      countSuppressedReason: null,
    });
  });

  it("uses the earliest log when it precedes every regimen start", () => {
    expect(run([log(ago(10)), log(ago(80), "spotting"), log(ago(30))], [regimen(ago(20), null)])).toEqual({
      today: TODAY,
      anchorType: "tracking_start",
      anchorDate: ago(80),
      daysWithoutNaturalBleed: 80,
      guardrailLevel: "soft_info",
      countSuppressedReason: null,
    });
  });

  it("is not used when any candidate exists, even if tracking started earlier", () => {
    expect(run([log(ago(200)), log(ago(5), "withdrawal_bleed")], [regimen(ago(300), null)])).toMatchObject({
      anchorType: "withdrawal_bleed",
      anchorDate: ago(5),
    });
  });
});

describe("isActivePillRegimen", () => {
  it.each([
    ["started earlier, endedAt null", regimen(ago(400), null, true), true],
    ["starts today, endedAt null", regimen(TODAY, null, true), true],
    ["ends tomorrow", regimen(ago(400), addDays(TODAY, 1), true), true],
    ["ends today (stopped today)", regimen(ago(400), TODAY, true), false],
    ["ended yesterday", regimen(ago(400), ago(1), true), false],
    ["starts tomorrow", regimen(addDays(TODAY, 1), null, true), false],
    ["not the baseline pill", regimen(ago(400), null, false), false],
  ] as const)("%s → %s", (_name, r, active) => {
    expect(isActivePillRegimen(r, TODAY)).toBe(active);
  });
});

describe("computeAmenorrheaState: active pill regimen suppresses the count (checked first)", () => {
  const tomorrow = addDays(TODAY, 1);
  const activePill = regimen(ago(400), null, true);

  it("an active pill (endedAt null) suppresses the count on its own", () => {
    expect(run([], [activePill])).toEqual(SUPPRESSED);
  });

  it("suppression overrides natural_period / withdrawal_bleed logs, even ones dated today", () => {
    expect(run([log(ago(10), "natural_period"), log(ago(5), "withdrawal_bleed")], [activePill])).toEqual(SUPPRESSED);
    expect(run([log(TODAY, "natural_period")], [activePill])).toEqual(SUPPRESSED);
  });

  it("suppression overrides an older ended pill-stop regimen (two pill regimens, either order)", () => {
    const oldStop = regimen(ago(900), ago(500), true);
    expect(run([log(ago(30))], [oldStop, activePill])).toEqual(SUPPRESSED);
    expect(run([log(ago(30))], [activePill, oldStop])).toEqual(SUPPRESSED);
  });

  it("suppression overrides 400 days of tracking", () => {
    const logs = Array.from({ length: 401 }, (_, i) => log(ago(i), i % 7 === 0 ? "spotting" : "none"));
    expect(run(logs, [activePill, regimen(ago(400), null)])).toEqual(SUPPRESSED);
  });

  it("the reviewer's case: started 400 days ago, ends tomorrow → no Day 400, no nudge", () => {
    const state = run([log(ago(400))], [regimen(ago(400), tomorrow, true)]);
    expect(state).toEqual(SUPPRESSED);
    expect(state.daysWithoutNaturalBleed).toBeNull();
    expect(state.guardrailLevel).toBe("none");
  });

  it("endedAt tomorrow → suppressed", () => {
    expect(run([log(ago(50), "natural_period")], [regimen(ago(200), tomorrow, true)])).toEqual(SUPPRESSED);
  });

  it("a pill that starts today is already active", () => {
    expect(run([log(ago(50), "natural_period")], [regimen(TODAY, null, true)])).toEqual(SUPPRESSED);
  });

  it("endedAt today → pill_stop anchor at Day 0, not suppressed", () => {
    expect(run([log(ago(50), "natural_period")], [regimen(ago(200), TODAY, true)])).toEqual({
      today: TODAY,
      anchorType: "pill_stop",
      anchorDate: TODAY,
      daysWithoutNaturalBleed: 0,
      guardrailLevel: "none",
      countSuppressedReason: null,
    });
  });

  it("endedAt yesterday → pill_stop anchor at Day 1", () => {
    expect(run([], [regimen(ago(200), ago(1), true)])).toEqual({
      today: TODAY,
      anchorType: "pill_stop",
      anchorDate: ago(1),
      daysWithoutNaturalBleed: 1,
      guardrailLevel: "none",
      countSuppressedReason: null,
    });
  });

  it("a pill regimen starting tomorrow is not active", () => {
    expect(run([log(ago(5))], [regimen(tomorrow, null, true)])).toEqual({
      today: TODAY,
      anchorType: "tracking_start",
      anchorDate: ago(5),
      daysWithoutNaturalBleed: 5,
      guardrailLevel: "none",
      countSuppressedReason: null,
    });
    expect(run([], [regimen(tomorrow, null, true)])).toEqual({
      today: TODAY,
      anchorType: null,
      anchorDate: null,
      daysWithoutNaturalBleed: null,
      guardrailLevel: "none",
      countSuppressedReason: null,
    });
  });

  it("an active regimen that is not the baseline pill does not suppress", () => {
    expect(run([log(ago(95), "natural_period")], [regimen(ago(400), null, false)])).toEqual({
      today: TODAY,
      anchorType: "natural_period",
      anchorDate: ago(95),
      daysWithoutNaturalBleed: 95,
      guardrailLevel: "obgyn_check_nudge",
      countSuppressedReason: null,
    });
  });

  it("is input-order invariant", () => {
    const logs = [log(ago(80), "natural_period"), log(ago(40), "withdrawal_bleed"), log(ago(3), "cramps")];
    const regimens = [regimen(ago(900), ago(500), true), activePill, regimen(ago(50), null), regimen(tomorrow, null, true)];
    for (let seed = 1; seed <= 15; seed++) {
      expect(run(shuffled(logs, seed), shuffled(regimens, seed + 50))).toEqual(SUPPRESSED);
    }
  });

  it("still validates every input date while suppressed", () => {
    expect(() => computeAmenorrheaState({ today: TODAY, logs: [log("2026-9-05")], regimens: [activePill] })).toThrow(
      RangeError,
    );
    expect(() =>
      computeAmenorrheaState({ today: TODAY, logs: [], regimens: [activePill, regimen("2026-9-05", null)] }),
    ).toThrow(RangeError);
  });
});

describe("computeAmenorrheaState: no data", () => {
  it("returns null anchor fields and guardrail none", () => {
    expect(run([], [])).toEqual({
      today: TODAY,
      anchorType: null,
      anchorDate: null,
      daysWithoutNaturalBleed: null,
      guardrailLevel: "none",
      countSuppressedReason: null,
    });
  });

  it("rejects an invalid today", () => {
    expect(() => computeAmenorrheaState({ today: "2026-02-30", logs: [], regimens: [] })).toThrow(RangeError);
    expect(() => computeAmenorrheaState({ today: "today", logs: [], regimens: [] })).toThrow(RangeError);
  });

  it("rejects a today outside 1900-01-01 … 2999-12-31", () => {
    expect(() => computeAmenorrheaState({ today: "3000-01-01", logs: [], regimens: [] })).toThrow(RangeError);
    expect(() => computeAmenorrheaState({ today: "1800-06-01", logs: [], regimens: [] })).toThrow(RangeError);
    expect(() => computeAmenorrheaState({ today: "1899-12-31", logs: [], regimens: [] })).toThrow(RangeError);
    expect(run([], [], "1900-01-01").anchorType).toBeNull();
    expect(run([log("2999-12-01", "natural_period")], [], "2999-12-31")).toMatchObject({
      anchorDate: "2999-12-01",
      daysWithoutNaturalBleed: 30,
    });
  });
});

describe("computeAmenorrheaState: every input date is validated", () => {
  it("a malformed log date throws instead of silently sorting as 'future' (was: withdrawal_bleed Day 61)", () => {
    expect(() =>
      computeAmenorrheaState({
        today: "2026-12-01",
        logs: [
          { logDate: "2026-9-05", cycleSignal: "natural_period" },
          { logDate: "2026-10-01", cycleSignal: "withdrawal_bleed" },
        ],
        regimens: [],
      }),
    ).toThrow(RangeError);
  });

  it.each(["2026-9-05", "2026-02-30", "26-09-05", "", "1899-12-31", "3000-01-01"])(
    "log date %j throws RangeError (future, past or 'none' signal alike) without echoing it",
    (bad) => {
      for (const logs of [[log(bad)], [log(ago(3), "natural_period"), log(bad, "withdrawal_bleed")]]) {
        let error: unknown;
        try {
          computeAmenorrheaState({ today: TODAY, logs, regimens: [] });
        } catch (err) {
          error = err;
        }
        expect(error).toBeInstanceOf(RangeError);
        if (bad !== "") expect((error as Error).message).not.toContain(bad);
      }
    },
  );

  it("validates regimen startedAt and endedAt, including future and non-pill-stop regimens", () => {
    for (const bad of [
      regimen("2026-9-05", null),
      regimen("1899-12-31", ago(10), true),
      regimen(ago(30), "2026-11-3", true),
      regimen(ago(30), "3000-01-01", false),
      regimen("3000-01-01", null),
    ]) {
      expect(() => computeAmenorrheaState({ today: TODAY, logs: [log(ago(5))], regimens: [bad] })).toThrow(RangeError);
    }
  });
});

describe("computeAmenorrheaState: determinism", () => {
  const logs: LogIn[] = [
    log(ago(120), "natural_period"),
    log(ago(90), "natural_period"),
    log(ago(70), "withdrawal_bleed"),
    log(ago(65), "spotting"),
    log(ago(40)),
    log(ago(33), "withdrawal_bleed"),
    log(addDays(TODAY, 3), "natural_period"),
  ];
  const regimens: RegimenIn[] = [
    regimen(ago(500), ago(33), true),
    regimen(ago(400), ago(200), true),
    regimen(ago(30), null),
    regimen(addDays(TODAY, 5), null),
  ];
  const expected: AmenorrheaState = {
    today: TODAY,
    anchorType: "withdrawal_bleed",
    anchorDate: ago(33),
    daysWithoutNaturalBleed: 33,
    guardrailLevel: "none",
    countSuppressedReason: null,
  };

  it("does not depend on input array order", () => {
    expect(run(logs, regimens)).toEqual(expected);
    for (let seed = 1; seed <= 25; seed++) {
      expect(run(shuffled(logs, seed), shuffled(regimens, seed + 100))).toEqual(expected);
    }
  });

  it("does not mutate its inputs", () => {
    const input = deepFreeze({ today: TODAY, logs: [...logs], regimens: [...regimens] });
    const snapshot = JSON.stringify(input);
    expect(computeAmenorrheaState(input)).toEqual(expected);
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});

describe("computeAmenorrheaState: seed scenarios", () => {
  const EXPECTED = {
    "transition-60": { day: 60, level: "none" },
    "guardrail-92": { day: 92, level: "obgyn_check_nudge" },
  } as const;

  it.each(SCENARIO_NAMES)("%s anchors on the pill stop", (name) => {
    const scenario = buildScenario(name, TODAY);
    const input: AmenorrheaInput = {
      today: scenario.today,
      logs: scenario.logs.map(({ logDate, cycleSignal }) => ({ logDate, cycleSignal })),
      regimens: scenario.regimens.map(({ startedAt, endedAt, isBaselinePillStop }) => ({
        startedAt,
        endedAt,
        isBaselinePillStop,
      })),
    };
    const state = computeAmenorrheaState(input);
    expect(state).toEqual({
      today: TODAY,
      anchorType: "pill_stop",
      anchorDate: ago(EXPECTED[name].day),
      daysWithoutNaturalBleed: EXPECTED[name].day,
      guardrailLevel: EXPECTED[name].level,
      countSuppressedReason: null,
    });
    expect(state.anchorDate).toBe(scenario.expectedAnchor.date);
    expect(state.daysWithoutNaturalBleed).toBe(scenario.expectedAnchor.day);
    expect(AmenorrheaStateSchema.parse(state)).toEqual(state);
  });
});
