/**
 * Deterministic seed scenarios (pure: no DB, no clock, no Math.random).
 *
 * Every date is relative to `today`, and every random choice comes from a
 * fixed-seed mulberry32 PRNG, so content is reproducible apart from the date
 * shift. All names, clinics, and phone numbers are synthetic.
 *
 * Invariants (both scenarios; locked by tests/unit/seed-scenarios.test.ts):
 * - No natural_period / withdrawal_bleed, so the anchor is the pill stop.
 * - Logs cover today−N … today−1; today stays empty for the E2E check-in.
 * - ~70% of days are logged; many logs are partial.
 * - han_yak_doses only inside 한약 batch dates; exactly one day holds 3.
 * - Exactly 3 cramps/spotting days (2 cramps, 1 spotting).
 * - 8 casual raw notes: exactly one names the clinic, exactly one has the fake phone.
 */
import type { BodySignals, CycleSignal, IsoDate, Quality, RegimenType } from "../lib/domain/types";
import { addDays } from "../lib/server/dates";

export const SCENARIO_NAMES = ["transition-60", "guardrail-92"] as const;
export type ScenarioName = (typeof SCENARIO_NAMES)[number];
export const DEFAULT_SCENARIO: ScenarioName = "transition-60";

export function isScenarioName(value: string): value is ScenarioName {
  return (SCENARIO_NAMES as readonly string[]).includes(value);
}

/** Synthetic PII fixtures for the scrubber tests in M2/M3. */
export const SYNTHETIC_CLINIC_NAME = "가상테스트한의원";
export const SYNTHETIC_PHONE = "010-0000-0000";

export const LOGGED_DAY_RATIO = 0.7;

interface ScenarioConfig {
  seed: number;
  /** Logs cover today−logSpanDays … today−1. */
  logSpanDays: number;
  pillStartedDaysAgo: number;
  /** Expected anchor: Day N = this value. */
  pillStoppedDaysAgo: number;
  batch1StartDaysAgo: number;
  batch1EndDaysAgo: number;
  /** Batch #2 is still active (ended_at NULL). */
  batch2StartDaysAgo: number;
  inositolStartDaysAgo: number;
}

const CONFIGS: Record<ScenarioName, ScenarioConfig> = {
  "transition-60": {
    seed: 0x5eed0060,
    logSpanDays: 60,
    pillStartedDaysAgo: 400,
    pillStoppedDaysAgo: 60,
    batch1StartDaysAgo: 55,
    batch1EndDaysAgo: 26,
    batch2StartDaysAgo: 25,
    inositolStartDaysAgo: 50,
  },
  "guardrail-92": {
    seed: 0x5eed0092,
    logSpanDays: 92,
    pillStartedDaysAgo: 432,
    pillStoppedDaysAgo: 92,
    batch1StartDaysAgo: 85,
    batch1EndDaysAgo: 40,
    batch2StartDaysAgo: 39,
    inositolStartDaysAgo: 82,
  },
};

export interface SeedRegimen {
  type: RegimenType;
  label: string;
  clinicName: string | null;
  focusTags: string[];
  startedAt: IsoDate;
  endedAt: IsoDate | null;
  isBaselinePillStop: boolean;
  notes: string | null;
}

export interface SeedDailyLog {
  logDate: IsoDate;
  hanYakDoses: number | null;
  cycleSignal: CycleSignal;
  energyLevel: number | null;
  bodySignals: BodySignals;
  supplementsTaken: string[];
  rawNote: string | null;
}

export interface Scenario {
  name: ScenarioName;
  today: IsoDate;
  firstLogDate: IsoDate;
  lastLogDate: IsoDate;
  expectedAnchor: { type: "pill_stop"; date: IsoDate; day: number };
  regimens: SeedRegimen[];
  logs: SeedDailyLog[];
}

/** mulberry32: tiny, fast, deterministic 32-bit PRNG returning [0, 1). */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface DayOverride {
  hanYakDoses?: number;
  cycleSignal?: CycleSignal;
  energyLevel?: number;
  bodySignals?: BodySignals;
  rawNote?: string;
}

const lerp = (from: number, to: number, t: number) => from + (to - from) * t;

export function buildScenario(name: ScenarioName, today: IsoDate): Scenario {
  const cfg = CONFIGS[name];
  const rng = mulberry32(cfg.seed);
  const span = cfg.logSpanDays;
  const dateAgo = (daysAgo: number) => addDays(today, -daysAgo);

  const inBatch1 = (d: number) => d <= cfg.batch1StartDaysAgo && d >= cfg.batch1EndDaysAgo;
  const inBatch2 = (d: number) => d <= cfg.batch2StartDaysAgo;
  const inHanYakBatch = (d: number) => inBatch1(d) || inBatch2(d);
  /** 0 at the start of Batch #2 → 1 on today−1. */
  const batch2Progress = (d: number) =>
    inBatch2(d) ? (cfg.batch2StartDaysAgo - d) / Math.max(1, cfg.batch2StartDaysAgo - 1) : 0;

  /* ---------------- regimens ---------------- */
  const regimens: SeedRegimen[] = [
    {
      type: "western_med",
      label: "Oral Contraceptive (Stopped)",
      clinicName: null,
      focusTags: [],
      startedAt: dateAgo(cfg.pillStartedDaysAgo),
      endedAt: dateAgo(cfg.pillStoppedDaysAgo),
      isBaselinePillStop: true,
      notes: null,
    },
    {
      type: "han_yak",
      label: "한약 Batch #1",
      clinicName: SYNTHETIC_CLINIC_NAME,
      focusTags: ["circulation", "warmth"],
      startedAt: dateAgo(cfg.batch1StartDaysAgo),
      endedAt: dateAgo(cfg.batch1EndDaysAgo),
      isBaselinePillStop: false,
      notes: null,
    },
    {
      type: "han_yak",
      label: "한약 Batch #2",
      clinicName: SYNTHETIC_CLINIC_NAME,
      focusTags: ["warmth", "digestion"],
      startedAt: dateAgo(cfg.batch2StartDaysAgo),
      endedAt: null,
      isBaselinePillStop: false,
      notes: null,
    },
    {
      type: "supplement",
      label: "Inositol",
      clinicName: null,
      focusTags: [],
      startedAt: dateAgo(cfg.inositolStartDaysAgo),
      endedAt: null,
      isBaselinePillStop: false,
      notes: null,
    },
  ];

  /* ---------------- fixed story days (daysAgo → override) ---------------- */
  const spottingDay = Math.round(span * 0.3);
  const overrides = new Map<number, DayOverride>([
    [
      cfg.batch2StartDaysAgo,
      { hanYakDoses: 1, rawNote: `${SYNTHETIC_CLINIC_NAME} 다녀옴, 새 batch 받아옴. 저녁에 한 포 먹음` },
    ],
    [cfg.batch1StartDaysAgo - 5, { hanYakDoses: 1, energyLevel: 1, rawNote: "아침 한약만 먹음, 오후에 좀 피곤함" }],
    [
      Math.round(span * 0.6),
      { cycleSignal: "cramps", bodySignals: { pelvic_twinge: true }, rawNote: "아랫배 살짝 찌릿함, 그냥 기록용" },
    ],
    [spottingDay, { cycleSignal: "spotting", rawNote: "소량 출혈 조금 있었음 (spotting 정도)" }],
    [spottingDay + 1, { cycleSignal: "cramps", bodySignals: { pelvic_twinge: true } }],
    [
      Math.round(span * 0.75),
      { bodySignals: { digestion: "poor", bloating: true }, rawNote: "점심 먹고 속이 더부룩, 소화 안됨 ㅠ" },
    ],
    [
      Math.round(span * 0.5),
      { hanYakDoses: 2, rawNote: `택배 기사님 ${SYNTHETIC_PHONE} 연락옴, 한약 택배 내일 도착 예정` },
    ],
    [13, { hanYakDoses: 3 }],
    [
      8,
      {
        hanYakDoses: 2,
        bodySignals: { cold_hands_feet: false },
        rawNote: "한약 2번 다 먹음, 손발이 덜 차가운 느낌 feels better",
      },
    ],
    [4, { energyLevel: 3, bodySignals: { sleep: "good" }, rawNote: "컨디션 good! 잠도 푹 잤음" }],
  ]);

  for (const [daysAgo, o] of overrides) {
    if (daysAgo < 1 || daysAgo > span) throw new Error(`scenario ${name}: story day ${daysAgo} outside log span`);
    if (o.hanYakDoses !== undefined && !inHanYakBatch(daysAgo)) {
      throw new Error(`scenario ${name}: han_yak override on day −${daysAgo} is outside a batch`);
    }
  }
  if (overrides.size !== 10) throw new Error(`scenario ${name}: story days collide`);

  /* ---------------- which days are logged ---------------- */
  const targetLogged = Math.round(span * LOGGED_DAY_RATIO);
  const candidates: number[] = [];
  for (let d = span; d >= 1; d--) if (!overrides.has(d)) candidates.push(d);
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }
  const loggedDays = new Set<number>([...overrides.keys(), ...candidates.slice(0, targetLogged - overrides.size)]);

  /* ---------------- per-day content (ascending date) ---------------- */
  const logs: SeedDailyLog[] = [];
  for (let d = span; d >= 1; d--) {
    if (!loggedDays.has(d)) continue;
    const t = batch2Progress(d);
    const b2 = inBatch2(d);

    const shapeRoll = rng();
    let shape: "hanYakOnly" | "energyOnly" | "bodyOnly" | "full" =
      shapeRoll < 0.2 ? "hanYakOnly" : shapeRoll < 0.35 ? "energyOnly" : shapeRoll < 0.45 ? "bodyOnly" : "full";
    if (shape === "hanYakOnly" && !inHanYakBatch(d)) shape = "energyOnly";

    let hanYakDoses: number | null = null;
    if ((shape === "hanYakOnly" || shape === "full") && inHanYakBatch(d)) {
      const r = rng();
      hanYakDoses = r < 0.1 ? 0 : r < 0.45 ? 1 : 2;
    }

    let energyLevel: number | null = null;
    if (shape === "energyOnly" || shape === "full") {
      const r = rng();
      const pLow = b2 ? lerp(0.22, 0.1, t) : 0.3;
      const pGood = b2 ? lerp(0.25, 0.4, t) : 0.22;
      energyLevel = r < pLow ? 1 : r < 1 - pGood ? 2 : 3;
    }

    const bodySignals: BodySignals = {};
    if (shape === "bodyOnly" || shape === "full") {
      if (rng() < 0.75) bodySignals.cold_hands_feet = rng() < (b2 ? lerp(0.5, 0.12, t) : 0.65);
      if (rng() < 0.6) bodySignals.lower_abdomen_cold = rng() < (b2 ? lerp(0.45, 0.1, t) : 0.55);
      if (rng() < 0.6) {
        const r = rng();
        const pPoor = b2 ? lerp(0.25, 0.05, t) : 0.35;
        const pGood = b2 ? lerp(0.3, 0.65, t) : 0.2;
        const digestion: Quality = r < pPoor ? "poor" : r < 1 - pGood ? "ok" : "good";
        bodySignals.digestion = digestion;
      }
      if (rng() < 0.45) {
        const r = rng();
        bodySignals.sleep = r < 0.25 ? "poor" : r < 0.7 ? "ok" : "good";
      }
      if (rng() < 0.35) bodySignals.bloating = rng() < (b2 ? lerp(0.3, 0.08, t) : 0.35);
      if (rng() < 0.08) bodySignals.acne_flare = true;
    }

    const supplementsTaken: string[] = [];
    if (shape === "full" && rng() < 0.3) {
      if (d <= cfg.inositolStartDaysAgo && rng() < 0.85) supplementsTaken.push("Inositol");
      if (rng() < 0.35) supplementsTaken.push("Vitamin D");
      if (rng() < 0.2) supplementsTaken.push("Magnesium");
    }

    const o = overrides.get(d) ?? {};
    const log: SeedDailyLog = {
      logDate: dateAgo(d),
      hanYakDoses: o.hanYakDoses ?? hanYakDoses,
      cycleSignal: o.cycleSignal ?? "none",
      energyLevel: o.energyLevel ?? energyLevel,
      bodySignals: { ...bodySignals, ...o.bodySignals },
      supplementsTaken,
      rawNote: o.rawNote ?? null,
    };

    // A logged day always records at least one thing.
    const empty =
      log.hanYakDoses === null &&
      log.energyLevel === null &&
      log.cycleSignal === "none" &&
      Object.keys(log.bodySignals).length === 0 &&
      log.supplementsTaken.length === 0 &&
      log.rawNote === null;
    if (empty) log.energyLevel = 2;

    logs.push(log);
  }

  return {
    name,
    today,
    firstLogDate: dateAgo(span),
    lastLogDate: dateAgo(1),
    expectedAnchor: { type: "pill_stop", date: dateAgo(cfg.pillStoppedDaysAgo), day: cfg.pillStoppedDaysAgo },
    regimens,
    logs,
  };
}
