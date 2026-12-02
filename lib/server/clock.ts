/**
 * Server-side "today". The only place that turns an instant into a calendar
 * date. Domain code never calls this; it receives `today` as an argument.
 */
import type { IsoDate } from "../domain/types";

const formatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    // Throws RangeError for an unknown IANA zone.
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** True when `timeZone` is an IANA zone this runtime's Intl data recognizes. */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    dateFormatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** Calendar date of `now` in `timeZone`, as "YYYY-MM-DD". */
export function todayInTimeZone(timeZone: string, now: Date = new Date()): IsoDate {
  const parts = dateFormatter(timeZone).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
  const year = get("year");
  const month = get("month");
  const day = get("day");
  if (!year || !month || !day) throw new Error("todayInTimeZone: unexpected Intl output");
  return `${year.padStart(4, "0")}-${month}-${day}`;
}
