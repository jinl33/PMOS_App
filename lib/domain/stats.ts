/**
 * Deterministic window statistics (SPEC §4.2). Pure: no clock, no DB, no LLM.
 *
 * - Window = [dateFrom, dateTo] inclusive. Counts use in-window logs only;
 *   earlier logs only feed the anchor; logs after dateTo are ignored.
 * - Amenorrhea fields (including countSuppressedReason) are evaluated as of dateTo.
 * - Every input date (dateFrom, dateTo, each logDate including logs outside the
 *   window, each regimen startedAt/endedAt) must be a valid IsoDate in
 *   1900–2999; otherwise RangeError.
 * - Output never depends on input array order, and inputs are never mutated.
 * - No text scrubbing here: free-text fields (regimen label, focusTags,
 *   supplement names) must pass lib/ai/sanitize.ts before any LLM call.
 */
import { computeAmenorrheaState } from "./amenorrhea";
import { addDays, assertIsoDate, compareIsoDate, diffDays, isWithin, maxIsoDate } from "./dates";
import { round2 } from "./numbers";
import { assertRegimenDates, compareRegimenSummary, compareText, toRegimenSummary } from "./regimens";
import {
  HAN_YAK_FULL_DAY_DOSES,
  type BodySignals,
  type ComputeWindowStats,
  type DailyLog,
  type IsoDate,
  type Regimen,
  type WindowStats,
} from "./types";

type ConstitutionalTrends = WindowStats["constitutionalTrends"];
type HalfWindowCounts = ConstitutionalTrends["firstHalf"];
type TrendMarker = keyof ConstitutionalTrends["delta"];
type RegimenChange = WindowStats["regimenChanges"][number];

const MARKER_HOLDS: Record<TrendMarker, (signals: BodySignals) => boolean> = {
  coldHandsFeet: (s) => s.cold_hands_feet === true,
  lowerAbdomenCold: (s) => s.lower_abdomen_cold === true,
  digestionGood: (s) => s.digestion === "good",
  sleepGood: (s) => s.sleep === "good",
  bloating: (s) => s.bloating === true,
  pelvicTwinge: (s) => s.pelvic_twinge === true,
};

/** Builds a per-marker record with a fixed key order (stable JSON). */
function perMarker<T>(fn: (marker: TrendMarker) => T): Record<TrendMarker, T> {
  return {
    coldHandsFeet: fn("coldHandsFeet"),
    lowerAbdomenCold: fn("lowerAbdomenCold"),
    digestionGood: fn("digestionGood"),
    sleepGood: fn("sleepGood"),
    bloating: fn("bloating"),
    pelvicTwinge: fn("pelvicTwinge"),
  };
}

/**
 * Position of a change within its date:
 * 0 = "ended" of a regimen that started earlier,
 * 1 = a regimen that both starts and ends on this date (both of its events),
 * 2 = "started" of a regimen that ends later or is ongoing.
 * So across different regimens "ended" precedes "started" (Batch #1 ends,
 * Batch #2 starts), while a one-day regimen reads "started" then "ended".
 */
function sameDatePhase(change: RegimenChange): number {
  if (change.regimen.startedAt === change.regimen.endedAt) return 1;
  return change.kind === "ended" ? 0 : 2;
}

/** Within one one-day regimen identity (type + label + dates): "started" before "ended". */
const CHANGE_KIND_ORDER: Record<RegimenChange["kind"], number> = { started: 0, ended: 1 };

/**
 * regimenChanges order: date asc, sameDatePhase, label asc, type asc, kind
 * (started first), then the full summary. Lexicographic over per-event keys,
 * so it is a total order and never depends on input order.
 */
function compareRegimenChanges(a: RegimenChange, b: RegimenChange): number {
  return (
    compareIsoDate(a.date, b.date) ||
    sameDatePhase(a) - sameDatePhase(b) ||
    compareText(a.regimen.label, b.regimen.label) ||
    compareText(a.regimen.type, b.regimen.type) ||
    CHANGE_KIND_ORDER[a.kind] - CHANGE_KIND_ORDER[b.kind] ||
    compareRegimenSummary(a.regimen, b.regimen)
  );
}

function countHalf(
  windowLogs: ReadonlyArray<DailyLog>,
  dateFrom: IsoDate,
  dateTo: IsoDate,
  totalDays: number,
): HalfWindowCounts {
  const logs = windowLogs.filter((log) => isWithin(log.logDate, dateFrom, dateTo));
  return {
    dateFrom,
    dateTo,
    totalDays,
    daysLogged: logs.length,
    ...perMarker((marker) => logs.filter((log) => MARKER_HOLDS[marker](log.bodySignals)).length),
  };
}

/**
 * round2(second/secondDays − first/firstDays), or null when either half has no
 * logged days. The difference is formed as one exact integer ratio, so only a
 * single (correctly rounded) division happens before round2.
 */
function rateDifference(second: number, secondDays: number, first: number, firstDays: number): number | null {
  if (secondDays === 0 || firstDays === 0) return null;
  return round2((second * firstDays - first * secondDays) / (secondDays * firstDays));
}

function constitutionalTrends(
  windowLogs: ReadonlyArray<DailyLog>,
  dateFrom: IsoDate,
  dateTo: IsoDate,
  totalDays: number,
): ConstitutionalTrends {
  const firstDays = Math.floor(totalDays / 2);
  // When firstDays is 0 (1-day window) the first half is the empty range
  // [dateFrom, dateFrom − 1].
  const firstHalf = countHalf(windowLogs, dateFrom, addDays(dateFrom, firstDays - 1), firstDays);
  const secondHalf = countHalf(windowLogs, addDays(dateFrom, firstDays), dateTo, totalDays - firstDays);
  return {
    firstHalf,
    secondHalf,
    delta: perMarker((m) => secondHalf[m] - firstHalf[m]),
    rateDelta: perMarker((m) =>
      rateDifference(secondHalf[m], secondHalf.daysLogged, firstHalf[m], firstHalf.daysLogged),
    ),
  };
}

/**
 * Days per supplement. Tags are deduped per day by trim().toLowerCase(); blank
 * tags are skipped. Display name = trimmed spelling from the earliest log date
 * holding that key (same-day tie: code-point-smallest spelling).
 * Sorted by days desc, then name asc (code point).
 */
function supplementDays(chronologicalLogs: ReadonlyArray<DailyLog>): WindowStats["supplementDays"] {
  const tallies = new Map<string, { name: string; days: number }>();
  for (const log of chronologicalLogs) {
    const spellingByKey = new Map<string, string>();
    for (const tag of log.supplementsTaken) {
      const spelling = tag.trim();
      if (spelling === "") continue;
      const key = spelling.toLowerCase();
      const previous = spellingByKey.get(key);
      if (previous === undefined || spelling < previous) spellingByKey.set(key, spelling);
    }
    for (const [key, spelling] of spellingByKey) {
      const tally = tallies.get(key);
      // Logs are processed in ascending date order, so the first sighting is the earliest.
      if (tally === undefined) tallies.set(key, { name: spelling, days: 1 });
      else tally.days += 1;
    }
  }
  return [...tallies.values()].sort((a, b) => b.days - a.days || compareText(a.name, b.name));
}

/**
 * Exact pill discontinuation date (SPEC §5.3): the latest endedAt among
 * isBaselinePillStop regimens with endedAt <= dateTo — the same candidate rule
 * as the pill_stop anchor in computeAmenorrheaState (startedAt is not checked).
 * Uses ALL regimens, so a stop before dateFrom (or one that lost the anchor to
 * a later bleed) is still reported. null when none qualifies.
 */
function latestPillStopDate(regimens: ReadonlyArray<Regimen>, dateTo: IsoDate): IsoDate | null {
  let latest: IsoDate | null = null;
  for (const r of regimens) {
    if (r.isBaselinePillStop && r.endedAt !== null && r.endedAt <= dateTo) {
      latest = maxIsoDate(latest, r.endedAt);
    }
  }
  return latest;
}

export const computeWindowStats: ComputeWindowStats = ({ dateFrom, dateTo, logs, regimens }) => {
  const totalDaysInWindow = diffDays(dateTo, dateFrom) + 1; // throws RangeError on an invalid date
  if (totalDaysInWindow < 1) throw new RangeError("computeWindowStats: dateFrom must be on or before dateTo");

  const seenDates = new Set<IsoDate>();
  for (const log of logs) {
    assertIsoDate(log.logDate);
    if (seenDates.has(log.logDate)) throw new Error(`computeWindowStats: duplicate logDate ${log.logDate}`);
    seenDates.add(log.logDate);
  }
  for (const regimen of regimens) assertRegimenDates(regimen);

  const logsUpToDateTo = logs.filter((log) => log.logDate <= dateTo);
  const windowLogs = logsUpToDateTo
    .filter((log) => log.logDate >= dateFrom)
    .sort((a, b) => compareIsoDate(a.logDate, b.logDate));

  const amenorrhea = computeAmenorrheaState({ today: dateTo, logs: logsUpToDateTo, regimens });

  let daysWithAnyDose = 0;
  let daysWithFullTwoDoses = 0;
  let totalPouchesLogged = 0;
  for (const { hanYakDoses } of windowLogs) {
    if (hanYakDoses === null) continue;
    totalPouchesLogged += hanYakDoses;
    if (hanYakDoses >= 1) daysWithAnyDose += 1;
    if (hanYakDoses >= HAN_YAK_FULL_DAY_DOSES) daysWithFullTwoDoses += 1;
  }

  const countEnergy = (level: number) => windowLogs.filter((log) => log.energyLevel === level).length;

  const regimenChanges: RegimenChange[] = [];
  for (const regimen of regimens) {
    if (isWithin(regimen.startedAt, dateFrom, dateTo)) {
      regimenChanges.push({ date: regimen.startedAt, kind: "started", regimen: toRegimenSummary(regimen) });
    }
    if (regimen.endedAt !== null && isWithin(regimen.endedAt, dateFrom, dateTo)) {
      regimenChanges.push({ date: regimen.endedAt, kind: "ended", regimen: toRegimenSummary(regimen) });
    }
  }
  regimenChanges.sort(compareRegimenChanges);

  const stats: WindowStats = {
    dateFrom,
    dateTo,
    totalDaysInWindow,
    daysLogged: windowLogs.length,
    daysWithoutNaturalBleed: amenorrhea.daysWithoutNaturalBleed,
    anchorType: amenorrhea.anchorType,
    anchorDate: amenorrhea.anchorDate,
    guardrailLevel: amenorrhea.guardrailLevel,
    countSuppressedReason: amenorrhea.countSuppressedReason,
    pillStopDate: latestPillStopDate(regimens, dateTo),
    hanYakAdherence: { daysWithAnyDose, daysWithFullTwoDoses, totalPouchesLogged },
    energyDistribution: { low: countEnergy(1), steady: countEnergy(2), good: countEnergy(3) },
    cycleEvents: windowLogs.flatMap((log) =>
      log.cycleSignal === "none" ? [] : [{ date: log.logDate, signal: log.cycleSignal }],
    ),
    constitutionalTrends: constitutionalTrends(windowLogs, dateFrom, dateTo, totalDaysInWindow),
    supplementDays: supplementDays(windowLogs),
    activeRegimens: regimens
      .filter((r) => r.startedAt <= dateTo && (r.endedAt === null || r.endedAt >= dateFrom))
      .map(toRegimenSummary)
      .sort(compareRegimenSummary),
    regimenChanges,
  };
  return stats;
};
