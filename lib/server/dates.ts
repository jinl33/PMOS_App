/**
 * Pure calendar-date helpers for `IsoDate` strings ("YYYY-MM-DD").
 *
 * All arithmetic anchors each date at 12:00 UTC, so DST transitions and the
 * host time zone can never shift the result by a day. No clock access here.
 */
import type { IsoDate } from "../domain/types";

const MS_PER_DAY = 86_400_000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar date in strict "YYYY-MM-DD" form (rejects 2026-02-30). */
export function isIsoDate(value: string): boolean {
  return parseIsoDate(value) !== null;
}

function parseIsoDate(value: string): number | null {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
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

/** `date` shifted by `days` whole calendar days (negative goes back). */
export function addDays(date: IsoDate, days: number): IsoDate {
  if (!Number.isInteger(days)) throw new RangeError("addDays: days must be an integer");
  return new Date(toUtcNoon(date) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Whole calendar days from `from` to `to` (`to − from`); negative when `to` is earlier. */
export function diffDays(to: IsoDate, from: IsoDate): number {
  return Math.round((toUtcNoon(to) - toUtcNoon(from)) / MS_PER_DAY);
}
