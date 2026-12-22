import { diffDays } from "@/lib/domain/dates";
import type { IsoDate, Regimen } from "@/lib/domain/types";

export interface RegimenRow {
  regimen: Regimen;
  /** First and last visible column (inclusive). */
  start: number;
  end: number;
  /** Bar edges: open = the regimen continues beyond that side of the range. */
  openStart: boolean;
  openEnd: boolean;
}

/**
 * Regimens overlapping the visible days (oldest first, ending at `today`),
 * clamped to those columns. Starts after `today` are ignored. A regimen whose
 * end date is on or before the range end (including today) gets a closed end;
 * only a missing or later end date leaves the bar open on the right.
 */
export function regimenRows(regimens: readonly Regimen[], days: readonly IsoDate[], today: IsoDate): RegimenRow[] {
  if (days.length === 0) return [];
  const from = days[0];
  const last = days[days.length - 1];
  const rangeEnd = last < today ? last : today;
  const rows: RegimenRow[] = [];
  for (const regimen of regimens) {
    if (regimen.startedAt > rangeEnd) continue;
    const closed = regimen.endedAt !== null && regimen.endedAt <= rangeEnd;
    const endDate = closed && regimen.endedAt !== null ? regimen.endedAt : rangeEnd;
    if (endDate < from) continue;
    rows.push({
      regimen,
      start: Math.max(0, diffDays(regimen.startedAt, from)),
      end: Math.min(days.length - 1, diffDays(endDate, from)),
      openStart: regimen.startedAt < from,
      openEnd: !closed,
    });
  }
  return rows;
}
