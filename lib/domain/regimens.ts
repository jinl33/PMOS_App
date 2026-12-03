/**
 * Regimen helpers (pure). All ordering is plain code-point comparison, never
 * localeCompare, so results do not depend on the runtime locale.
 */
import { assertIsoDate } from "./dates";
import type { IsoDate, Regimen, RegimenSummary } from "./types";

/** Code-point string comparator (`a < b`); locale-independent. */
export function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Element-wise code-point comparison; a proper prefix sorts first. */
function compareTextArrays(a: ReadonlyArray<string>, b: ReadonlyArray<string>): number {
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i++) {
    const cmp = compareText(a[i], b[i]);
    if (cmp !== 0) return cmp;
  }
  return a.length - b.length;
}

/** Date ascending; null (still ongoing) sorts last. */
function compareEndedAt(a: IsoDate | null, b: IsoDate | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return compareText(a, b);
}

/**
 * Throws RangeError unless startedAt (and endedAt, when set) is a valid IsoDate
 * in the supported range. Defense in depth: string comparison of a malformed
 * date (e.g. "2026-9-05") would otherwise silently misorder it.
 */
export function assertRegimenDates(regimen: Pick<Regimen, "startedAt" | "endedAt">): void {
  assertIsoDate(regimen.startedAt);
  if (regimen.endedAt !== null) assertIsoDate(regimen.endedAt);
}

/** Active on `date`: started on or before it and not ended before it (inclusive both ends). */
export function isRegimenActiveOn(regimen: Pick<Regimen, "startedAt" | "endedAt">, date: IsoDate): boolean {
  return regimen.startedAt <= date && (regimen.endedAt === null || regimen.endedAt >= date);
}

/** LLM-safe view: drops id, clinicName, notes and createdAt; copies focusTags. */
export function toRegimenSummary(regimen: Regimen): RegimenSummary {
  return {
    type: regimen.type,
    label: regimen.label,
    focusTags: [...regimen.focusTags],
    startedAt: regimen.startedAt,
    endedAt: regimen.endedAt,
    isBaselinePillStop: regimen.isBaselinePillStop,
  };
}

/**
 * Total order over RegimenSummary: startedAt asc, label asc, type asc, then
 * endedAt asc (null last), isBaselinePillStop (false first), focusTags. Two
 * summaries compare equal only when every field is equal, so sorting with it
 * never depends on input order.
 */
export function compareRegimenSummary(a: RegimenSummary, b: RegimenSummary): number {
  return (
    compareText(a.startedAt, b.startedAt) ||
    compareText(a.label, b.label) ||
    compareText(a.type, b.type) ||
    compareEndedAt(a.endedAt, b.endedAt) ||
    Number(a.isBaselinePillStop) - Number(b.isBaselinePillStop) ||
    compareTextArrays(a.focusTags, b.focusTags)
  );
}

/** Ends in "Z" or a numeric UTC offset ("+09:00", "+0900", "+09"). */
const EXPLICIT_ZONE_RE = /(?:[Zz]|[+-]\d{2}(?::?\d{2})?)$/;

/**
 * Epoch milliseconds of a timestamp. Requires an explicit zone: Date.parse reads
 * a zone-less date-time as host-local time, which would make the result depend
 * on the server's time zone. Throws RangeError (value-free message) otherwise.
 */
function timestampMs(value: string): number {
  const ms = EXPLICIT_ZONE_RE.test(value) ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms)) throw new RangeError("createdAt must be a parsable timestamp with an explicit UTC offset");
  return ms;
}

interface HeaderCandidate {
  regimen: Regimen;
  createdMs: number;
}

/**
 * Header preference order: startedAt desc, createdAt desc (by instant, so
 * "…T10:00+09:00" is earlier than "…T02:00Z"), label asc, id asc.
 */
function compareForHeader(a: HeaderCandidate, b: HeaderCandidate): number {
  return (
    compareText(b.regimen.startedAt, a.regimen.startedAt) ||
    b.createdMs - a.createdMs ||
    compareText(a.regimen.label, b.regimen.label) ||
    compareText(a.regimen.id, b.regimen.id)
  );
}

/**
 * Label shown next to "Day N" (TodayResponse.headerRegimenLabel): the most
 * recently started han_yak regimen active on `date`; else the most recently
 * started active regimen of any type; else null.
 */
export function pickHeaderRegimenLabel(regimens: ReadonlyArray<Regimen>, date: IsoDate): string | null {
  assertIsoDate(date);
  // Validate every regimen up front (not only the compared ones), so the
  // outcome never depends on which regimens happen to be active or tied.
  const candidates: HeaderCandidate[] = regimens.map((regimen) => {
    assertRegimenDates(regimen);
    return { regimen, createdMs: timestampMs(regimen.createdAt) };
  });
  const active = candidates.filter((c) => isRegimenActiveOn(c.regimen, date));
  const hanYak = active.filter((c) => c.regimen.type === "han_yak");
  const pool = hanYak.length > 0 ? hanYak : active;
  let best: HeaderCandidate | null = null;
  for (const candidate of pool) {
    if (best === null || compareForHeader(candidate, best) < 0) best = candidate;
  }
  return best === null ? null : best.regimen.label;
}
