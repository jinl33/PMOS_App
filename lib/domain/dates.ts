/**
 * Pure calendar-date helpers for `IsoDate` strings ("YYYY-MM-DD").
 *
 * All arithmetic anchors each date at 12:00 UTC, so DST transitions and the
 * host time zone can never shift the result by a day. No clock access here.
 *
 * Valid IsoDate strings are fixed-width, so plain code-point comparison
 * (`a < b`) orders them chronologically. The comparison helpers below rely on
 * that and do not re-validate their inputs; use `assertIsoDate` at a boundary.
 *
 * Supported range: 1900-01-01 … 2999-12-31, the same bounds as IsoDateSchema.
 * isIsoDate / assertIsoDate and every *input* of addDays / diffDays enforce it.
 * The *output* of addDays is deliberately not range-checked, so internal
 * empty-range arithmetic such as addDays("1900-01-01", -1) === "1899-12-31"
 * still works; such a result throws if it is passed back into addDays/diffDays.
 */
import type { IsoDate } from "./types";

const MS_PER_DAY = 86_400_000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** IsoDateSchema bounds: 1900-01-01 … 2999-12-31. */
const MIN_YEAR = 1900;
const MAX_YEAR = 2999;

/** True for a real calendar date in strict "YYYY-MM-DD" form within 1900–2999 (rejects 2026-02-30). */
export function isIsoDate(value: string): boolean {
  return parseIsoDate(value) !== null;
}

/** Throws RangeError unless `value` is a real calendar date in strict "YYYY-MM-DD" form within 1900–2999. */
export function assertIsoDate(value: string): asserts value is IsoDate {
  toUtcNoon(value);
}

function parseIsoDate(value: string): number | null {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  if (year < MIN_YEAR || year > MAX_YEAR) return null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day, 12);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  return ms;
}

function toUtcNoon(date: IsoDate): number {
  const ms = parseIsoDate(date);
  if (ms === null) throw new RangeError(`Invalid IsoDate: expected YYYY-MM-DD`);
  return ms;
}

/**
 * `date` shifted by `days` whole calendar days (negative goes back).
 * `date` must be in the supported range; the result is only required to be a
 * 4-digit-year "YYYY-MM-DD" (see the module note on empty ranges).
 */
export function addDays(date: IsoDate, days: number): IsoDate {
  if (!Number.isInteger(days)) throw new RangeError("addDays: days must be an integer");
  const result = new Date(toUtcNoon(date) + days * MS_PER_DAY).toISOString().slice(0, 10);
  // Years outside 0000–9999 serialize as "+010000-…" / "-000001-…".
  if (!ISO_DATE_RE.test(result)) throw new RangeError("addDays: result is outside 0000–9999");
  return result;
}

/** Whole calendar days from `from` to `to` (`to − from`); negative when `to` is earlier. */
export function diffDays(to: IsoDate, from: IsoDate): number {
  return Math.round((toUtcNoon(to) - toUtcNoon(from)) / MS_PER_DAY);
}

/** Sort comparator: negative when `a` is earlier, positive when later, 0 when equal. */
export function compareIsoDate(a: IsoDate, b: IsoDate): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** The later of two dates; a null side means "no date" and yields the other. */
export function maxIsoDate(a: IsoDate | null, b: IsoDate | null): IsoDate | null {
  if (a === null) return b;
  if (b === null) return a;
  return a < b ? b : a;
}

/** The earlier of two dates; a null side means "no date" and yields the other. */
export function minIsoDate(a: IsoDate | null, b: IsoDate | null): IsoDate | null {
  if (a === null) return b;
  if (b === null) return a;
  return b < a ? b : a;
}

/** True when `from <= date <= to` (inclusive). Always false for an empty range (from > to). */
export function isWithin(date: IsoDate, from: IsoDate, to: IsoDate): boolean {
  return from <= date && date <= to;
}
