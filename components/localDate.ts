import type { IsoDate } from "@/lib/domain/types";

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/**
 * The device's local calendar date as YYYY-MM-DD (SPEC §4: "today" is the
 * client-provided date for UI requests). Uses local getFullYear / getMonth /
 * getDate, never toISOString(), which would give the UTC date.
 */
export function localIsoDate(now: Date = new Date()): IsoDate {
  return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
