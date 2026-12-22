import { describe, expect, it } from "vitest";
import { buildScenario, mulberry32, SCENARIO_NAMES } from "@/db/scenarios";
import { addDays } from "@/lib/domain/dates";
import { round2 } from "@/lib/domain/numbers";
import { computeWindowStats } from "@/lib/domain/stats";
import {
  WindowStatsSchema,
  type DailyLog,
  type IsoDate,
  type Regimen,
  type RegimenSummary,
  type WindowStats,
  type WindowStatsInput,
} from "@/lib/domain/types";

/* ------------------------------------------------------------------ */
/* Builders                                                            */
/* ------------------------------------------------------------------ */

/** A DailyLog with every optional field empty. Built by hand (no zod parse) so tags keep their raw spacing. */
function log(logDate: IsoDate, overrides: Partial<DailyLog> = {}): DailyLog {
  return {
    logDate,
    hanYakDoses: null,
    cycleSignal: "none",
    energyLevel: null,
    bodySignals: {},
    supplementsTaken: [],
    rawNote: null,
    llmParsedJson: null,
    userVerified: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

let nextId = 1;
function regimen(overrides: Partial<Regimen>): Regimen {
  return {
    id: `00000000-0000-4000-8000-${String(nextId++).padStart(12, "0")}`,
    type: "supplement",
    label: "Regimen",
    clinicName: null,
    focusTags: [],
    startedAt: "2026-01-01",
    endedAt: null,
    isBaselinePillStop: false,
    notes: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** Runs the engine and asserts the result always satisfies the locked schema. */
function run(input: WindowStatsInput): WindowStats {
  const stats = computeWindowStats(input);
  expect(WindowStatsSchema.parse(stats)).toEqual(stats);
  return stats;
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

const ZERO_MARKERS = {
  coldHandsFeet: 0,
  lowerAbdomenCold: 0,
  digestionGood: 0,
  sleepGood: 0,
  bloating: 0,
  pelvicTwinge: 0,
};
const NULL_RATES = {
  coldHandsFeet: null,
  lowerAbdomenCold: null,
  digestionGood: null,
  sleepGood: null,
  bloating: null,
  pelvicTwinge: null,
};

/* ------------------------------------------------------------------ */
/* Hand-computed 7-day fixture: 2026-03-01 … 2026-03-07                */
/* ------------------------------------------------------------------ */

const FROM = "2026-03-01";
const TO = "2026-03-07";

const FIXTURE_LOGS: DailyLog[] = [
  // Before the window: sets the anchor, never counted.
  log("2026-02-20", {
    cycleSignal: "natural_period",
    hanYakDoses: 2,
    energyLevel: 1,
    bodySignals: { cold_hands_feet: true },
    supplementsTaken: ["Zinc"],
  }),
  log("2026-03-01", {
    hanYakDoses: 2,
    energyLevel: 1,
    bodySignals: { cold_hands_feet: true, lower_abdomen_cold: true, digestion: "poor" },
    supplementsTaken: ["Inositol", " inositol "],
  }),
  log("2026-03-02", {
    hanYakDoses: 1,
    energyLevel: 2,
    cycleSignal: "cramps",
    bodySignals: { cold_hands_feet: true, sleep: "good", bloating: true, pelvic_twinge: true },
    supplementsTaken: ["vitamin D"],
  }),
  // A row with every field empty still counts as a logged day.
  log("2026-03-03"),
  // 2026-03-04 not logged.
  log("2026-03-05", {
    hanYakDoses: 3,
    energyLevel: 3,
    cycleSignal: "spotting",
    bodySignals: { cold_hands_feet: false, digestion: "good", sleep: "good" },
    supplementsTaken: ["Vitamin D", "Inositol"],
  }),
  log("2026-03-06", {
    hanYakDoses: 0,
    energyLevel: 2,
    bodySignals: { digestion: "good", lower_abdomen_cold: false, bloating: false },
    supplementsTaken: ["INOSITOL", "Magnesium"],
  }),
  log("2026-03-07", {
    energyLevel: 3,
    cycleSignal: "cramps",
    bodySignals: { cold_hands_feet: true, sleep: "ok", pelvic_twinge: true, acne_flare: true, mood: "calm" },
    supplementsTaken: ["Omega-3"],
    rawNote: "가상테스트한의원 다녀옴",
  }),
  // After dateTo: ignored everywhere (would otherwise become the anchor).
  log("2026-03-08", {
    cycleSignal: "natural_period",
    hanYakDoses: 3,
    energyLevel: 1,
    bodySignals: { cold_hands_feet: true },
    supplementsTaken: ["Zinc"],
  }),
];

const PILL = regimen({
  type: "western_med",
  label: "Oral Contraceptive (Stopped)",
  startedAt: "2025-01-01",
  endedAt: "2026-01-10",
  isBaselinePillStop: true,
});
const BATCH_1 = regimen({
  type: "han_yak",
  label: "한약 Batch #1",
  clinicName: "가상테스트한의원",
  focusTags: ["circulation", "warmth"],
  startedAt: "2026-02-01",
  endedAt: "2026-03-03",
  notes: "private",
});
const BATCH_2 = regimen({
  type: "han_yak",
  label: "한약 Batch #2",
  clinicName: "가상테스트한의원",
  focusTags: ["warmth", "digestion"],
  startedAt: "2026-03-04",
  endedAt: null,
});
const INOSITOL = regimen({ type: "supplement", label: "Inositol", startedAt: "2026-02-15" });
const ACUPUNCTURE = regimen({ type: "acupuncture", label: "Acupuncture", startedAt: "2026-03-08" });
const VITAMIN_D = regimen({ type: "supplement", label: "Vitamin D", startedAt: "2026-03-01", endedAt: "2026-03-01" });

const FIXTURE_REGIMENS: Regimen[] = [PILL, BATCH_1, BATCH_2, INOSITOL, ACUPUNCTURE, VITAMIN_D];

const SUMMARY: Record<"batch1" | "batch2" | "inositol" | "vitaminD", RegimenSummary> = {
  batch1: {
    type: "han_yak",
    label: "한약 Batch #1",
    focusTags: ["circulation", "warmth"],
    startedAt: "2026-02-01",
    endedAt: "2026-03-03",
    isBaselinePillStop: false,
  },
  batch2: {
    type: "han_yak",
    label: "한약 Batch #2",
    focusTags: ["warmth", "digestion"],
    startedAt: "2026-03-04",
    endedAt: null,
    isBaselinePillStop: false,
  },
  inositol: {
    type: "supplement",
    label: "Inositol",
    focusTags: [],
    startedAt: "2026-02-15",
    endedAt: null,
    isBaselinePillStop: false,
  },
  vitaminD: {
    type: "supplement",
    label: "Vitamin D",
    focusTags: [],
    startedAt: "2026-03-01",
    endedAt: "2026-03-01",
    isBaselinePillStop: false,
  },
};

const EXPECTED: WindowStats = {
  dateFrom: FROM,
  dateTo: TO,
  totalDaysInWindow: 7,
  daysLogged: 6,
  daysWithoutNaturalBleed: 15, // 2026-02-20 → 2026-03-07 (Feb 2026 has 28 days)
  anchorType: "natural_period",
  anchorDate: "2026-02-20",
  guardrailLevel: "none",
  countSuppressedReason: null,
  pillStopDate: "2026-01-10", // PILL ended before the window; the natural period still wins the anchor
  hanYakAdherence: { daysWithAnyDose: 3, daysWithFullTwoDoses: 2, totalPouchesLogged: 6 },
  energyDistribution: { low: 1, steady: 2, good: 2 },
  cycleEvents: [
    { date: "2026-03-02", signal: "cramps" },
    { date: "2026-03-05", signal: "spotting" },
    { date: "2026-03-07", signal: "cramps" },
  ],
  constitutionalTrends: {
    firstHalf: {
      dateFrom: "2026-03-01",
      dateTo: "2026-03-03",
      totalDays: 3,
      daysLogged: 3,
      coldHandsFeet: 2,
      lowerAbdomenCold: 1,
      digestionGood: 0,
      sleepGood: 1,
      bloating: 1,
      pelvicTwinge: 1,
    },
    secondHalf: {
      dateFrom: "2026-03-04",
      dateTo: "2026-03-07",
      totalDays: 4,
      daysLogged: 3,
      coldHandsFeet: 1,
      lowerAbdomenCold: 0,
      digestionGood: 2,
      sleepGood: 1,
      bloating: 0,
      pelvicTwinge: 1,
    },
    delta: { coldHandsFeet: -1, lowerAbdomenCold: -1, digestionGood: 2, sleepGood: 0, bloating: -1, pelvicTwinge: 0 },
    rateDelta: {
      coldHandsFeet: -0.33, // 1/3 − 2/3
      lowerAbdomenCold: -0.33, // 0/3 − 1/3
      digestionGood: 0.67, // 2/3 − 0/3
      sleepGood: 0, // 1/3 − 1/3
      bloating: -0.33, // 0/3 − 1/3
      pelvicTwinge: 0, // 1/3 − 1/3
    },
  },
  supplementDays: [
    { name: "Inositol", days: 3 },
    { name: "vitamin D", days: 2 }, // earliest spelling (03-02) wins over the later "Vitamin D"
    { name: "Magnesium", days: 1 },
    { name: "Omega-3", days: 1 },
  ],
  activeRegimens: [SUMMARY.batch1, SUMMARY.inositol, SUMMARY.vitaminD, SUMMARY.batch2],
  regimenChanges: [
    // One-day regimen (starts and ends 03-01): its own "started" precedes its "ended".
    { date: "2026-03-01", kind: "started", regimen: SUMMARY.vitaminD },
    { date: "2026-03-01", kind: "ended", regimen: SUMMARY.vitaminD },
    { date: "2026-03-03", kind: "ended", regimen: SUMMARY.batch1 },
    { date: "2026-03-04", kind: "started", regimen: SUMMARY.batch2 },
  ],
};

const FIXTURE: WindowStatsInput = { dateFrom: FROM, dateTo: TO, logs: FIXTURE_LOGS, regimens: FIXTURE_REGIMENS };

describe("computeWindowStats: hand-computed 7-day fixture", () => {
  it("matches every field of the expected WindowStats", () => {
    expect(run(FIXTURE)).toEqual(EXPECTED);
  });

  it("emits keys in schema order (stable JSON for the brief cache)", () => {
    const stats = run(FIXTURE);
    expect(Object.keys(stats)).toEqual(Object.keys(WindowStatsSchema.shape));
    expect(JSON.stringify(stats)).toBe(JSON.stringify(WindowStatsSchema.parse(stats)));
  });

  it("does not depend on input array order", () => {
    const baseline = JSON.stringify(run(FIXTURE));
    for (let seed = 1; seed <= 25; seed++) {
      const stats = run({ ...FIXTURE, logs: shuffled(FIXTURE_LOGS, seed), regimens: shuffled(FIXTURE_REGIMENS, seed * 7) });
      expect(stats).toEqual(EXPECTED);
      expect(JSON.stringify(stats)).toBe(baseline);
    }
  });

  it("does not mutate its inputs and returns fresh arrays", () => {
    const input = deepFreeze(structuredClone(FIXTURE));
    const snapshot = JSON.stringify(input);
    const stats = computeWindowStats(input);
    expect(stats).toEqual(EXPECTED);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(stats.activeRegimens[0].focusTags).not.toBe(input.regimens[1].focusTags);
  });

  it("drops id / clinicName / notes / createdAt but does not scrub free text", () => {
    const stats = run(FIXTURE);
    for (const r of [...stats.activeRegimens, ...stats.regimenChanges.map((c) => c.regimen)]) {
      expect(Object.keys(r).sort()).toEqual(["endedAt", "focusTags", "isBaselinePillStop", "label", "startedAt", "type"]);
    }
    const labelled = run({
      ...FIXTURE,
      regimens: [regimen({ label: "가상테스트한의원 한약", startedAt: FROM, clinicName: "가상테스트한의원" })],
    });
    expect(labelled.activeRegimens[0].label).toBe("가상테스트한의원 한약");
  });
});

/* ------------------------------------------------------------------ */
/* Window bounds & halves                                              */
/* ------------------------------------------------------------------ */

describe("computeWindowStats: window bounds", () => {
  it("throws RangeError when dateFrom > dateTo or a bound is not a real date", () => {
    expect(() => computeWindowStats({ dateFrom: "2026-03-08", dateTo: "2026-03-07", logs: [], regimens: [] })).toThrow(
      RangeError,
    );
    expect(() => computeWindowStats({ dateFrom: "2026-02-30", dateTo: "2026-03-07", logs: [], regimens: [] })).toThrow(
      RangeError,
    );
    expect(() => computeWindowStats({ dateFrom: "2026-03-01", dateTo: "nope", logs: [], regimens: [] })).toThrow(RangeError);
  });

  it("throws RangeError for a window outside 1900-01-01 … 2999-12-31", () => {
    for (const [dateFrom, dateTo] of [
      ["3000-01-01", "3000-01-07"],
      ["2999-12-25", "3000-01-01"],
      ["1899-12-25", "1900-01-01"],
      ["1800-06-01", "1800-06-07"],
    ]) {
      expect(() => computeWindowStats({ dateFrom, dateTo, logs: [], regimens: [] })).toThrow(RangeError);
    }
  });

  it("accepts the 1900-01-01 lower bound; a 1-day window's empty first half ends on 1899-12-31", () => {
    const stats = run({ dateFrom: "1900-01-01", dateTo: "1900-01-01", logs: [log("1900-01-01")], regimens: [] });
    expect(stats.constitutionalTrends.firstHalf).toEqual({
      ...ZERO_MARKERS,
      dateFrom: "1900-01-01",
      dateTo: "1899-12-31",
      totalDays: 0,
      daysLogged: 0,
    });
    expect(stats).toMatchObject({ anchorType: "tracking_start", anchorDate: "1900-01-01", daysWithoutNaturalBleed: 0 });
    expect(run({ dateFrom: "2999-12-25", dateTo: "2999-12-31", logs: [], regimens: [] }).totalDaysInWindow).toBe(7);
  });

  it("throws RangeError for a malformed or out-of-range logDate anywhere in the input, without echoing it", () => {
    for (const bad of ["2026-9-05", "2026-02-30", "3000-01-01", "1899-12-31", ""]) {
      for (const logs of [
        [log(bad), log("2026-03-02")], // malformed date sorts before the window as a string
        [log("2026-03-02"), log(bad, { cycleSignal: "natural_period" })],
      ]) {
        let error: unknown;
        try {
          computeWindowStats({ dateFrom: FROM, dateTo: TO, logs, regimens: [] });
        } catch (err) {
          error = err;
        }
        expect(error).toBeInstanceOf(RangeError);
        if (bad !== "") expect((error as Error).message).not.toContain(bad);
      }
    }
  });

  it("throws RangeError for a malformed or out-of-range regimen date", () => {
    for (const bad of [{ startedAt: "2026-9-05" }, { startedAt: "1899-01-01" }, { endedAt: "2026-3-1" }, { endedAt: "3001-01-01" }]) {
      expect(() =>
        computeWindowStats({ dateFrom: FROM, dateTo: TO, logs: [], regimens: [regimen({ startedAt: "2026-02-01", ...bad })] }),
      ).toThrow(RangeError);
    }
  });

  it("throws on a duplicate logDate, wherever it falls", () => {
    for (const date of ["2026-02-01", "2026-03-04", "2026-03-09"]) {
      const logs = [log("2026-03-02"), log(date, { energyLevel: 1 }), log(date, { energyLevel: 3 })];
      expect(() => computeWindowStats({ dateFrom: FROM, dateTo: TO, logs, regimens: [] })).toThrow(
        /duplicate logDate/,
      );
    }
  });

  // Hand-written table (dateFrom 2026-03-01): n, dateTo, first-half days, first-half dateTo,
  // second-half days, second-half dateFrom.
  it.each([
    [1, "2026-03-01", 0, "2026-02-28", 1, "2026-03-01"],
    [2, "2026-03-02", 1, "2026-03-01", 1, "2026-03-02"],
    [3, "2026-03-03", 1, "2026-03-01", 2, "2026-03-02"],
    [4, "2026-03-04", 2, "2026-03-02", 2, "2026-03-03"],
    [5, "2026-03-05", 2, "2026-03-02", 3, "2026-03-03"],
    [6, "2026-03-06", 3, "2026-03-03", 3, "2026-03-04"],
    [7, "2026-03-07", 3, "2026-03-03", 4, "2026-03-04"],
    [30, "2026-03-30", 15, "2026-03-15", 15, "2026-03-16"],
    [31, "2026-03-31", 15, "2026-03-15", 16, "2026-03-16"],
    [60, "2026-04-29", 30, "2026-03-30", 30, "2026-03-31"],
    [90, "2026-05-29", 45, "2026-04-14", 45, "2026-04-15"],
    [366, "2027-03-01", 183, "2026-08-30", 183, "2026-08-31"],
  ] as const)(
    "splits a %s-day window ending %s into %s days (to %s) + %s days (from %s)",
    (n, dateTo, firstDays, firstTo, secondDays, secondFrom) => {
      const stats = run({ dateFrom: FROM, dateTo, logs: [], regimens: [] });
      const { firstHalf, secondHalf } = stats.constitutionalTrends;
      expect(stats.totalDaysInWindow).toBe(n);
      expect(firstHalf).toMatchObject({ dateFrom: FROM, dateTo: firstTo, totalDays: firstDays });
      expect(secondHalf).toMatchObject({ dateFrom: secondFrom, dateTo, totalDays: secondDays });
    },
  );

  it("even window: 6 days split 3 / 3", () => {
    const logs = [
      log("2026-03-03", { bodySignals: { bloating: true } }),
      log("2026-03-04", { bodySignals: { bloating: true } }),
      log("2026-03-06", { bodySignals: { bloating: true, digestion: "good" } }),
    ];
    const { constitutionalTrends: t } = run({ dateFrom: FROM, dateTo: "2026-03-06", logs, regimens: [] });
    expect(t.firstHalf).toEqual({ ...ZERO_MARKERS, dateFrom: FROM, dateTo: "2026-03-03", totalDays: 3, daysLogged: 1, bloating: 1 });
    expect(t.secondHalf).toEqual({
      ...ZERO_MARKERS,
      dateFrom: "2026-03-04",
      dateTo: "2026-03-06",
      totalDays: 3,
      daysLogged: 2,
      bloating: 2,
      digestionGood: 1,
    });
    expect(t.delta).toEqual({ ...ZERO_MARKERS, bloating: 1, digestionGood: 1 });
    // bloating 2/2 − 1/1 = 0; digestion 1/2 − 0/1 = 0.5
    expect(t.rateDelta).toEqual({ ...ZERO_MARKERS, digestionGood: 0.5 });
  });

  it("odd window: 5 days split 2 / 3, the middle day belongs to the second half", () => {
    const logs = [log("2026-03-02", { bodySignals: { sleep: "good" } }), log("2026-03-03", { bodySignals: { sleep: "good" } })];
    const { constitutionalTrends: t } = run({ dateFrom: FROM, dateTo: "2026-03-05", logs, regimens: [] });
    expect(t.firstHalf).toMatchObject({ dateTo: "2026-03-02", totalDays: 2, daysLogged: 1, sleepGood: 1 });
    expect(t.secondHalf).toMatchObject({ dateFrom: "2026-03-03", totalDays: 3, daysLogged: 1, sleepGood: 1 });
    expect(t.rateDelta.sleepGood).toBe(0);
  });

  it("1-day window: the first half is the empty range [dateFrom, dateFrom − 1]", () => {
    const day = "2026-03-01";
    const stats = run({
      dateFrom: day,
      dateTo: day,
      logs: [log("2026-02-28", { cycleSignal: "withdrawal_bleed" }), log(day, { bodySignals: { cold_hands_feet: true } })],
      regimens: [],
    });
    expect(stats.totalDaysInWindow).toBe(1);
    expect(stats.daysLogged).toBe(1);
    expect(stats.constitutionalTrends).toEqual({
      firstHalf: { ...ZERO_MARKERS, dateFrom: day, dateTo: "2026-02-28", totalDays: 0, daysLogged: 0 },
      secondHalf: { ...ZERO_MARKERS, dateFrom: day, dateTo: day, totalDays: 1, daysLogged: 1, coldHandsFeet: 1 },
      delta: { ...ZERO_MARKERS, coldHandsFeet: 1 },
      rateDelta: NULL_RATES,
    });
    expect(stats).toMatchObject({ anchorType: "withdrawal_bleed", anchorDate: "2026-02-28", daysWithoutNaturalBleed: 1 });
  });

  it("empty window: zero counts, null rates, anchor from earlier data only", () => {
    const stats = run({
      dateFrom: FROM,
      dateTo: TO,
      logs: [log("2025-12-01", { cycleSignal: "natural_period", hanYakDoses: 2, energyLevel: 3, supplementsTaken: ["Zinc"] })],
      regimens: [],
    });
    expect(stats).toEqual({
      dateFrom: FROM,
      dateTo: TO,
      totalDaysInWindow: 7,
      daysLogged: 0,
      daysWithoutNaturalBleed: 96,
      anchorType: "natural_period",
      anchorDate: "2025-12-01",
      guardrailLevel: "obgyn_check_nudge",
      countSuppressedReason: null,
      pillStopDate: null,
      hanYakAdherence: { daysWithAnyDose: 0, daysWithFullTwoDoses: 0, totalPouchesLogged: 0 },
      energyDistribution: { low: 0, steady: 0, good: 0 },
      cycleEvents: [],
      constitutionalTrends: {
        firstHalf: { ...ZERO_MARKERS, dateFrom: FROM, dateTo: "2026-03-03", totalDays: 3, daysLogged: 0 },
        secondHalf: { ...ZERO_MARKERS, dateFrom: "2026-03-04", dateTo: TO, totalDays: 4, daysLogged: 0 },
        delta: ZERO_MARKERS,
        rateDelta: NULL_RATES,
      },
      supplementDays: [],
      activeRegimens: [],
      regimenChanges: [],
    });
  });

  it("no data at all → null anchor fields", () => {
    expect(run({ dateFrom: FROM, dateTo: TO, logs: [], regimens: [] })).toMatchObject({
      daysLogged: 0,
      daysWithoutNaturalBleed: null,
      anchorType: null,
      anchorDate: null,
      guardrailLevel: "none",
      countSuppressedReason: null,
    });
  });
});

describe("computeWindowStats: logs outside the window", () => {
  it("logs before dateFrom move the anchor but not the counts", () => {
    const inWindow = [log("2026-03-03", { hanYakDoses: 2, energyLevel: 2, bodySignals: { cold_hands_feet: true } })];
    const early = log("2026-02-25", {
      cycleSignal: "withdrawal_bleed",
      hanYakDoses: 3,
      energyLevel: 1,
      bodySignals: { cold_hands_feet: true },
      supplementsTaken: ["Zinc"],
    });
    const without = run({ dateFrom: FROM, dateTo: TO, logs: inWindow, regimens: [] });
    const withEarly = run({ dateFrom: FROM, dateTo: TO, logs: [early, ...inWindow], regimens: [] });
    expect(without).toMatchObject({ anchorType: "tracking_start", anchorDate: "2026-03-03", daysWithoutNaturalBleed: 4 });
    expect(withEarly).toMatchObject({ anchorType: "withdrawal_bleed", anchorDate: "2026-02-25", daysWithoutNaturalBleed: 10 });
    const countsOnly = (s: WindowStats) => ({ ...s, daysWithoutNaturalBleed: null, anchorType: null, anchorDate: null });
    expect(countsOnly(withEarly)).toEqual(countsOnly(without));
    expect(withEarly.daysLogged).toBe(1);
    expect(withEarly.hanYakAdherence.totalPouchesLogged).toBe(2);
    expect(withEarly.supplementDays).toEqual([]);
  });

  it("logs after dateTo are ignored everywhere", () => {
    const withoutLate = FIXTURE_LOGS.filter((l) => l.logDate <= TO);
    expect(run({ ...FIXTURE, logs: withoutLate })).toEqual(EXPECTED);
    const late = [log("2026-03-09", { cycleSignal: "withdrawal_bleed" }), log("2027-01-01", { cycleSignal: "natural_period" })];
    expect(run({ ...FIXTURE, logs: [...FIXTURE_LOGS, ...late] })).toEqual(EXPECTED);
  });
});

/* ------------------------------------------------------------------ */
/* Adherence, energy, cycle events                                     */
/* ------------------------------------------------------------------ */

describe("computeWindowStats: adherence, energy and cycle events", () => {
  it("counts han_yak days by threshold and sums pouches (null rows skipped)", () => {
    const logs = [
      log("2026-03-01", { hanYakDoses: 0 }),
      log("2026-03-02", { hanYakDoses: 1 }),
      log("2026-03-03", { hanYakDoses: 2 }),
      log("2026-03-04", { hanYakDoses: 3 }),
      log("2026-03-05", { hanYakDoses: null }),
      log("2026-03-06", { hanYakDoses: 2 }),
    ];
    expect(run({ dateFrom: FROM, dateTo: TO, logs, regimens: [] }).hanYakAdherence).toEqual({
      daysWithAnyDose: 4,
      daysWithFullTwoDoses: 3,
      totalPouchesLogged: 8,
    });
  });

  it("buckets energy 1/2/3 and ignores null", () => {
    const logs = [1, 1, 2, null, 3, 3, 3].map((energyLevel, i) => log(addDays(FROM, i), { energyLevel }));
    expect(run({ dateFrom: FROM, dateTo: TO, logs, regimens: [] }).energyDistribution).toEqual({ low: 2, steady: 1, good: 3 });
  });

  it("lists every non-'none' cycle signal ascending by date", () => {
    const logs = [
      log("2026-03-06", { cycleSignal: "natural_period" }),
      log("2026-03-01", { cycleSignal: "spotting" }),
      log("2026-03-04", { cycleSignal: "none" }),
      log("2026-03-03", { cycleSignal: "withdrawal_bleed" }),
      log("2026-03-02", { cycleSignal: "cramps" }),
    ];
    const stats = run({ dateFrom: FROM, dateTo: TO, logs, regimens: [] });
    expect(stats.cycleEvents).toEqual([
      { date: "2026-03-01", signal: "spotting" },
      { date: "2026-03-02", signal: "cramps" },
      { date: "2026-03-03", signal: "withdrawal_bleed" },
      { date: "2026-03-06", signal: "natural_period" },
    ]);
    expect(stats).toMatchObject({ anchorType: "natural_period", anchorDate: "2026-03-06", daysWithoutNaturalBleed: 1 });
  });

  it("counts body-signal markers only when explicitly true / 'good'", () => {
    const logs = [
      log("2026-03-04", {
        bodySignals: {
          cold_hands_feet: true,
          lower_abdomen_cold: true,
          digestion: "good",
          sleep: "good",
          bloating: true,
          pelvic_twinge: true,
        },
      }),
      log("2026-03-05", {
        bodySignals: {
          cold_hands_feet: false,
          lower_abdomen_cold: false,
          digestion: "ok",
          sleep: "poor",
          bloating: false,
          pelvic_twinge: false,
          acne_flare: true,
        },
      }),
      log("2026-03-06", { bodySignals: {} }),
    ];
    const { secondHalf } = run({ dateFrom: FROM, dateTo: TO, logs, regimens: [] }).constitutionalTrends;
    expect(secondHalf).toEqual({
      dateFrom: "2026-03-04",
      dateTo: TO,
      totalDays: 4,
      daysLogged: 3,
      coldHandsFeet: 1,
      lowerAbdomenCold: 1,
      digestionGood: 1,
      sleepGood: 1,
      bloating: 1,
      pelvicTwinge: 1,
    });
  });
});

/* ------------------------------------------------------------------ */
/* rateDelta & round2                                                  */
/* ------------------------------------------------------------------ */

describe("round2", () => {
  it.each([
    [0.125, 0.13],
    [-0.125, -0.13],
    [1.005, 1.01],
    [-1.005, -1.01],
    [2.675, 2.68],
    [0.285, 0.29],
    [1.255, 1.26],
    [0.005, 0.01],
    [-0.005, -0.01],
    [0.225, 0.23],
    [1 / 3, 0.33],
    [2 / 3, 0.67],
    [-2 / 3, -0.67],
    [0.5, 0.5],
    [1, 1],
    [-1, -1],
    [123.456, 123.46],
    [0.994, 0.99],
    [0.995, 1],
    [-0.995, -1],
  ])("round2(%s) → %s", (input, expected) => {
    expect(round2(input)).toBe(expected);
  });

  it("normalizes −0 (never returns −0)", () => {
    for (const input of [-0.004, -0.0001, -1e-7, -0, 0, 0.004, 1e-9]) {
      expect(Object.is(round2(input), 0)).toBe(true);
    }
    expect(Object.is(round2(-0.004), -0)).toBe(false);
  });

  it("returns integers beyond 2^52 unchanged", () => {
    expect(round2(2 ** 52)).toBe(2 ** 52);
    expect(round2(-(2 ** 53))).toBe(-(2 ** 53));
    expect(round2(Number.MAX_VALUE)).toBe(Number.MAX_VALUE);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])("rejects %s", (input) => {
    expect(() => round2(input)).toThrow(RangeError);
  });
});

describe("computeWindowStats: rateDelta", () => {
  /** 16-day window; first half 04-01…04-08, second half 04-09…04-16. */
  function halves(firstLogged: number, firstCold: number, secondLogged: number, secondCold: number): WindowStats {
    const logs: DailyLog[] = [];
    for (let i = 0; i < firstLogged; i++) {
      logs.push(log(addDays("2026-04-01", i), { bodySignals: { cold_hands_feet: i < firstCold } }));
    }
    for (let i = 0; i < secondLogged; i++) {
      logs.push(log(addDays("2026-04-09", i), { bodySignals: { cold_hands_feet: i < secondCold } }));
    }
    return run({ dateFrom: "2026-04-01", dateTo: "2026-04-16", logs, regimens: [] });
  }

  it("forms the difference exactly, then rounds once (3/5 − 3/8 = 0.225 → 0.23)", () => {
    // Naive float subtraction gives 0.22499999999999998 → 0.22.
    expect(3 / 5 - 3 / 8).not.toBe(0.225);
    const up = halves(8, 3, 5, 3).constitutionalTrends;
    expect(up.delta.coldHandsFeet).toBe(0);
    expect(up.rateDelta.coldHandsFeet).toBe(0.23);
    const down = halves(5, 3, 8, 3).constitutionalTrends;
    expect(down.rateDelta.coldHandsFeet).toBe(-0.23);
  });

  it("rounds a half-cent rate away from zero (1/8 → 0.13, −1/8 → −0.13)", () => {
    expect(halves(8, 0, 8, 1).constitutionalTrends.rateDelta.coldHandsFeet).toBe(0.13);
    expect(halves(8, 1, 8, 0).constitutionalTrends.rateDelta.coldHandsFeet).toBe(-0.13);
  });

  it("is 0 (not −0) when the rates match", () => {
    const rate = halves(4, 2, 6, 3).constitutionalTrends.rateDelta.coldHandsFeet;
    expect(Object.is(rate, 0)).toBe(true);
  });

  it("is null for every marker when either half has 0 logged days", () => {
    expect(halves(0, 0, 5, 3).constitutionalTrends).toMatchObject({
      delta: { coldHandsFeet: 3 },
      rateDelta: NULL_RATES,
    });
    expect(halves(4, 2, 0, 0).constitutionalTrends).toMatchObject({
      delta: { coldHandsFeet: -2 },
      rateDelta: NULL_RATES,
    });
    expect(halves(0, 0, 0, 0).constitutionalTrends.rateDelta).toEqual(NULL_RATES);
  });
});

/* ------------------------------------------------------------------ */
/* Supplements                                                         */
/* ------------------------------------------------------------------ */

describe("computeWindowStats: supplementDays", () => {
  const supplements = (logs: DailyLog[]) => run({ dateFrom: FROM, dateTo: TO, logs, regimens: [] }).supplementDays;

  it("dedupes a tag within one day by trim + lowercase", () => {
    expect(supplements([log("2026-03-02", { supplementsTaken: ["Inositol", "inositol", " INOSITOL "] })])).toEqual([
      { name: "INOSITOL", days: 1 },
    ]);
  });

  it("same-day spellings: the code-point-smallest trimmed spelling wins", () => {
    expect(supplements([log("2026-03-02", { supplementsTaken: ["inositol", "Inositol"] })])).toEqual([
      { name: "Inositol", days: 1 },
    ]);
    expect(supplements([log("2026-03-02", { supplementsTaken: ["Inositol", "inositol"] })])).toEqual([
      { name: "Inositol", days: 1 },
    ]);
  });

  it("the earliest log date's spelling wins, in any input order", () => {
    const logs = [
      log("2026-03-05", { supplementsTaken: ["Vitamin D"] }),
      log("2026-03-02", { supplementsTaken: ["  vitamin d  "] }),
      log("2026-03-06", { supplementsTaken: ["VITAMIN D"] }),
    ];
    expect(supplements(logs)).toEqual([{ name: "vitamin d", days: 3 }]);
    expect(supplements([...logs].reverse())).toEqual([{ name: "vitamin d", days: 3 }]);
  });

  it("sorts by days desc, then name asc by code point", () => {
    const logs = [
      log("2026-03-01", { supplementsTaken: ["apple", "Zinc", "Mg", "비타민D"] }),
      log("2026-03-02", { supplementsTaken: ["Mg", "비타민D"] }),
      log("2026-03-03", { supplementsTaken: ["Mg", "Omega"] }),
    ];
    expect(supplements(logs)).toEqual([
      { name: "Mg", days: 3 },
      { name: "비타민D", days: 2 },
      { name: "Omega", days: 1 },
      { name: "Zinc", days: 1 },
      { name: "apple", days: 1 },
    ]);
  });

  it("skips blank tags and ignores supplements outside the window", () => {
    const logs = [
      log("2026-02-28", { supplementsTaken: ["Zinc"] }),
      log("2026-03-02", { supplementsTaken: ["   ", "", "Zinc "] }),
      log("2026-03-08", { supplementsTaken: ["Zinc", "Iron"] }),
    ];
    expect(supplements(logs)).toEqual([{ name: "Zinc", days: 1 }]);
  });
});

/* ------------------------------------------------------------------ */
/* Regimens                                                            */
/* ------------------------------------------------------------------ */

describe("computeWindowStats: activeRegimens & regimenChanges", () => {
  const stats = (regimens: Regimen[]) => run({ dateFrom: FROM, dateTo: TO, logs: [], regimens });
  const labels = (s: WindowStats) => s.activeRegimens.map((r) => r.label);
  const changes = (s: WindowStats) => s.regimenChanges.map((c) => `${c.date} ${c.kind} ${c.regimen.label}`);

  it("handles overlap edges at both window bounds", () => {
    const s = stats([
      regimen({ label: "ends on dateFrom", startedAt: "2026-02-01", endedAt: FROM }),
      regimen({ label: "starts on dateTo", startedAt: TO }),
      regimen({ label: "ended before", startedAt: "2026-02-01", endedAt: "2026-02-28" }),
      regimen({ label: "starts after", startedAt: "2026-03-08" }),
      regimen({ label: "spans window", startedAt: "2026-02-01", endedAt: "2026-03-10" }),
      regimen({ label: "ongoing", startedAt: "2026-01-15" }),
      regimen({ label: "inside", startedAt: "2026-03-03", endedAt: "2026-03-05" }),
    ]);
    expect(labels(s)).toEqual(["ongoing", "ends on dateFrom", "spans window", "inside", "starts on dateTo"]);
    expect(changes(s)).toEqual([
      "2026-03-01 ended ends on dateFrom",
      "2026-03-03 started inside",
      "2026-03-05 ended inside",
      "2026-03-07 started starts on dateTo",
    ]);
  });

  it("sorts activeRegimens by startedAt, then label, then type (code point)", () => {
    const s = stats([
      regimen({ label: "b", type: "supplement", startedAt: "2026-03-02" }),
      regimen({ label: "B", type: "supplement", startedAt: "2026-03-02" }),
      regimen({ label: "B", type: "acupuncture", startedAt: "2026-03-02" }),
      regimen({ label: "z", type: "han_yak", startedAt: "2026-03-01" }),
    ]);
    expect(s.activeRegimens.map((r) => `${r.startedAt} ${r.label} ${r.type}`)).toEqual([
      "2026-03-01 z han_yak",
      "2026-03-02 B acupuncture",
      "2026-03-02 B supplement",
      "2026-03-02 b supplement",
    ]);
  });

  it("orders same-date changes: ended before started, then label asc, then the full summary", () => {
    const s = stats([
      regimen({ label: "B start", startedAt: "2026-03-03" }),
      regimen({ label: "A start", startedAt: "2026-03-03" }),
      regimen({ label: "D end", startedAt: "2026-02-01", endedAt: "2026-03-03" }),
      regimen({ label: "C end", startedAt: "2026-02-20", endedAt: "2026-03-03" }),
      regimen({ label: "Same", type: "supplement", startedAt: "2026-03-03" }),
      regimen({ label: "Same", type: "acupuncture", startedAt: "2026-03-03" }),
      regimen({ label: "Z early", startedAt: "2026-03-02" }),
    ]);
    expect(s.regimenChanges.map((c) => `${c.date} ${c.kind} ${c.regimen.label} ${c.regimen.type}`)).toEqual([
      "2026-03-02 started Z early supplement",
      "2026-03-03 ended C end supplement",
      "2026-03-03 ended D end supplement",
      "2026-03-03 started A start supplement",
      "2026-03-03 started B start supplement",
      "2026-03-03 started Same acupuncture",
      "2026-03-03 started Same supplement",
    ]);
  });

  it("same date, different regimens: Batch #1 ends before Batch #2 starts", () => {
    const s = stats([
      regimen({ type: "han_yak", label: "한약 Batch #2", startedAt: "2026-03-04" }),
      regimen({ type: "han_yak", label: "한약 Batch #1", startedAt: "2026-02-01", endedAt: "2026-03-04" }),
    ]);
    expect(changes(s)).toEqual(["2026-03-04 ended 한약 Batch #1", "2026-03-04 started 한약 Batch #2"]);
  });

  it("a one-day regimen reads 'started' then 'ended', between other regimens' ends and starts", () => {
    const regimens = [
      regimen({ label: "Z starts", startedAt: "2026-03-04" }),
      regimen({ label: "One day", startedAt: "2026-03-04", endedAt: "2026-03-04" }),
      regimen({ label: "A ends", startedAt: "2026-02-01", endedAt: "2026-03-04" }),
    ];
    const expected = [
      "2026-03-04 ended A ends",
      "2026-03-04 started One day",
      "2026-03-04 ended One day",
      "2026-03-04 started Z starts",
    ];
    for (let seed = 1; seed <= 10; seed++) expect(changes(stats(shuffled(regimens, seed)))).toEqual(expected);
  });

  it("one-day regimens: all 'started' events of one identity (type + label + dates) precede its 'ended' events", () => {
    const regimens = [
      regimen({ label: "Vit", startedAt: "2026-03-02", endedAt: "2026-03-02", focusTags: ["b"] }),
      regimen({ label: "Vit", startedAt: "2026-03-02", endedAt: "2026-03-02", focusTags: ["a"] }),
      regimen({ label: "Vit", type: "acupuncture", startedAt: "2026-03-02", endedAt: "2026-03-02" }),
      regimen({ label: "Fish", startedAt: "2026-03-02", endedAt: "2026-03-02" }),
    ];
    const expected = [
      "2026-03-02 started Fish supplement -",
      "2026-03-02 ended Fish supplement -",
      "2026-03-02 started Vit acupuncture -",
      "2026-03-02 ended Vit acupuncture -",
      "2026-03-02 started Vit supplement a",
      "2026-03-02 started Vit supplement b",
      "2026-03-02 ended Vit supplement a",
      "2026-03-02 ended Vit supplement b",
    ];
    const render = (st: WindowStats) =>
      st.regimenChanges.map((c) => `${c.date} ${c.kind} ${c.regimen.label} ${c.regimen.type} ${c.regimen.focusTags.join(",") || "-"}`);
    for (let seed = 1; seed <= 10; seed++) expect(render(stats(shuffled(regimens, seed)))).toEqual(expected);
  });

  it("is order-invariant even when regimens differ only in non-sort fields", () => {
    const regimens = [
      regimen({ label: "X", startedAt: "2026-03-02", focusTags: ["b"] }),
      regimen({ label: "X", startedAt: "2026-03-02", focusTags: ["a"] }),
      regimen({ label: "X", startedAt: "2026-03-02", endedAt: "2026-03-04" }),
      regimen({ label: "X", startedAt: "2026-03-02", type: "western_med", isBaselinePillStop: true, endedAt: "2026-03-04" }),
      regimen({ label: "X", startedAt: "2026-03-02", type: "western_med", endedAt: "2026-03-04" }),
    ];
    const baseline = JSON.stringify(stats(regimens));
    for (let seed = 1; seed <= 20; seed++) {
      expect(JSON.stringify(stats(shuffled(regimens, seed)))).toBe(baseline);
    }
  });
});

/* ------------------------------------------------------------------ */
/* Active pill regimen (SPEC §4.1, Option A)                           */
/* ------------------------------------------------------------------ */

describe("computeWindowStats: active pill regimen as of dateTo", () => {
  // Pill taken 2025-01-01 … 2026-03-10 (stops on 03-10).
  const pill = regimen({
    type: "western_med",
    label: "Oral Contraceptive",
    startedAt: "2025-01-01",
    endedAt: "2026-03-10",
    isBaselinePillStop: true,
  });
  const logs = [
    log("2026-02-10", { cycleSignal: "withdrawal_bleed" }),
    log("2026-03-02", { cycleSignal: "natural_period", hanYakDoses: 2, energyLevel: 3 }),
    log("2026-03-05", { hanYakDoses: 1, bodySignals: { cold_hands_feet: true } }),
    log("2026-03-12", { energyLevel: 2 }),
  ];
  const PILL_SUMMARY = {
    type: "western_med",
    label: "Oral Contraceptive",
    focusTags: [],
    startedAt: "2025-01-01",
    endedAt: "2026-03-10",
    isBaselinePillStop: true,
  } as const;

  it("a window whose dateTo falls while the pill is active → null/none amenorrhea fields + reason", () => {
    const stats = run({ dateFrom: FROM, dateTo: TO, logs, regimens: [pill] });
    expect(stats).toMatchObject({
      daysWithoutNaturalBleed: null,
      anchorType: null,
      anchorDate: null,
      guardrailLevel: "none",
      countSuppressedReason: "active_pill_regimen",
    });
    // Everything else is still counted normally.
    expect(stats).toMatchObject({
      daysLogged: 2,
      hanYakAdherence: { daysWithAnyDose: 2, daysWithFullTwoDoses: 1, totalPouchesLogged: 3 },
      energyDistribution: { low: 0, steady: 0, good: 1 },
      cycleEvents: [{ date: "2026-03-02", signal: "natural_period" }],
      activeRegimens: [PILL_SUMMARY],
      regimenChanges: [],
    });
  });

  it("is order-invariant while suppressed", () => {
    const others = [pill, regimen({ label: "Old pill", type: "western_med", startedAt: "2020-01-01", endedAt: "2021-01-01", isBaselinePillStop: true })];
    const baseline = JSON.stringify(run({ dateFrom: FROM, dateTo: TO, logs, regimens: others }));
    for (let seed = 1; seed <= 10; seed++) {
      const stats = run({ dateFrom: FROM, dateTo: TO, logs: shuffled(logs, seed), regimens: shuffled(others, seed) });
      expect(JSON.stringify(stats)).toBe(baseline);
      expect(stats.countSuppressedReason).toBe("active_pill_regimen");
    }
  });

  it("a window ending on the stop day → pill_stop at Day 0, reason null", () => {
    expect(run({ dateFrom: "2026-03-04", dateTo: "2026-03-10", logs, regimens: [pill] })).toMatchObject({
      daysWithoutNaturalBleed: 0,
      anchorType: "pill_stop",
      anchorDate: "2026-03-10",
      guardrailLevel: "none",
      countSuppressedReason: null,
    });
  });

  it("a window ending after the stop → normal values, reason null", () => {
    const stats = run({ dateFrom: "2026-03-08", dateTo: "2026-03-14", logs, regimens: [pill] });
    expect(stats).toMatchObject({
      daysLogged: 1,
      daysWithoutNaturalBleed: 4,
      anchorType: "pill_stop",
      anchorDate: "2026-03-10",
      guardrailLevel: "none",
      countSuppressedReason: null,
      regimenChanges: [{ date: "2026-03-10", kind: "ended", regimen: PILL_SUMMARY }],
    });
  });
});

/* ------------------------------------------------------------------ */
/* Seed scenarios                                                      */
/* ------------------------------------------------------------------ */

describe("computeWindowStats: seed scenarios", () => {
  const TODAY = "2026-12-01";
  const EXPECTED_DAY = { "transition-60": 60, "guardrail-92": 92 } as const;

  it.each(SCENARIO_NAMES)("%s: 30-day window is schema-valid and anchored on the pill stop", (name) => {
    const s = buildScenario(name, TODAY);
    const logs: DailyLog[] = s.logs.map((l) => log(l.logDate, { ...l }));
    const regimens: Regimen[] = s.regimens.map((r) => regimen({ ...r }));
    const dateTo = addDays(TODAY, -1);
    const dateFrom = addDays(dateTo, -29);
    const stats = run({ dateFrom, dateTo, logs, regimens });
    const inWindow = s.logs.filter((l) => l.logDate >= dateFrom && l.logDate <= dateTo);
    expect(stats).toMatchObject({
      totalDaysInWindow: 30,
      daysLogged: inWindow.length,
      anchorType: "pill_stop",
      anchorDate: s.expectedAnchor.date,
      daysWithoutNaturalBleed: EXPECTED_DAY[name] - 1,
      countSuppressedReason: null,
    });
    expect(stats.hanYakAdherence.totalPouchesLogged).toBe(inWindow.reduce((sum, l) => sum + (l.hanYakDoses ?? 0), 0));
    expect(stats.activeRegimens.map((r) => r.label)).toContain("한약 Batch #2");
    expect(JSON.stringify(stats)).not.toContain("가상테스트한의원");
  });
});

describe("computeWindowStats: pillStopDate (SPEC §5.3)", () => {
  const pill = (over: Partial<Regimen>) =>
    regimen({ type: "western_med", label: "OC", startedAt: "2026-01-01", isBaselinePillStop: true, ...over });
  const D_TO = "2026-12-21";
  const D_FROM = addDays(D_TO, -29);
  const stopDate = (regimens: Regimen[], logs: DailyLog[] = []) =>
    run({ dateFrom: D_FROM, dateTo: D_TO, logs, regimens }).pillStopDate;

  it("keeps a pill stop before the window even when a later withdrawal bleed wins the anchor", () => {
    const stats = run({
      dateFrom: D_FROM,
      dateTo: D_TO,
      logs: [log("2026-09-05", { cycleSignal: "withdrawal_bleed" })],
      regimens: [pill({ endedAt: "2026-09-01" })],
    });
    expect(stats).toMatchObject({ anchorType: "withdrawal_bleed", anchorDate: "2026-09-05", pillStopDate: "2026-09-01" });
    expect(stats.activeRegimens).toEqual([]);
    expect(stats.regimenChanges).toEqual([]);
  });

  it("is null with no pill regimen, a still-active pill, or a non-baseline pill", () => {
    expect(stopDate([])).toBeNull();
    expect(stopDate([pill({ endedAt: null })])).toBeNull();
    expect(stopDate([pill({ endedAt: "2026-09-01", isBaselinePillStop: false })])).toBeNull();
  });

  it("takes the latest qualifying endedAt, in any input order", () => {
    const regimens = [pill({ endedAt: "2026-05-01" }), pill({ startedAt: "2026-06-01", endedAt: "2026-11-30" }), pill({ endedAt: "2026-08-15" })];
    expect(stopDate(regimens)).toBe("2026-11-30");
    expect(stopDate([...regimens].reverse())).toBe("2026-11-30");
  });

  it("ignores stops after dateTo; a stop on dateTo counts", () => {
    expect(stopDate([pill({ endedAt: "2026-12-22" })])).toBeNull();
    expect(stopDate([pill({ endedAt: "2026-12-25" }), pill({ endedAt: "2026-10-01" })])).toBe("2026-10-01");
    expect(stopDate([pill({ endedAt: D_TO })])).toBe(D_TO);
  });

  // Reviewer NIT 3 (intended change): same candidate rule as the pill_stop anchor
  // (amenorrhea.ts): only endedAt <= dateTo matters, startedAt is not checked.
  it("matches the anchor rule: a stop <= dateTo counts even if startedAt is later (invalid row)", () => {
    const regimens = [pill({ startedAt: "2026-12-22", endedAt: "2026-12-20" })];
    expect(stopDate(regimens)).toBe("2026-12-20");
    const s = run({ dateFrom: D_FROM, dateTo: D_TO, logs: [], regimens });
    expect(s).toMatchObject({ anchorType: "pill_stop", anchorDate: "2026-12-20", pillStopDate: "2026-12-20" });
  });
});
