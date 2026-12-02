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

/**
 * Header preference order: startedAt desc, createdAt desc, label asc, id asc.
 * createdAt is compared as a string: the API serializes TIMESTAMPTZ with
 * toISOString() (fixed-width UTC), so code-point order is chronological.
 */
function compareForHeader(a: Regimen, b: Regimen): number {
  return (
    compareText(b.startedAt, a.startedAt) ||
    compareText(b.createdAt, a.createdAt) ||
    compareText(a.label, b.label) ||
    compareText(a.id, b.id)
  );
}

/**
 * Label shown next to "Day N" (TodayResponse.headerRegimenLabel): the most
 * recently started han_yak regimen active on `date`; else the most recently
 * started active regimen of any type; else null.
 */
export function pickHeaderRegimenLabel(regimens: ReadonlyArray<Regimen>, date: IsoDate): string | null {
  assertIsoDate(date);
  const active = regimens.filter((r) => isRegimenActiveOn(r, date));
  const hanYak = active.filter((r) => r.type === "han_yak");
  const pool = hanYak.length > 0 ? hanYak : active;
  let best: Regimen | null = null;
  for (const regimen of pool) {
    if (best === null || compareForHeader(regimen, best) < 0) best = regimen;
  }
  return best === null ? null : best.label;
}
