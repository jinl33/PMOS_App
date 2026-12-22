import type { IsoDate } from "@/lib/domain/types";
import type { Locale } from "@/lib/i18n/strings";

const INTL_LOCALE: Record<Locale, string> = { ko: "ko-KR", en: "en-US" };

/**
 * Formats a calendar date for display. The date is pinned to 12:00 UTC and
 * formatted in UTC, so the device time zone can never shift it by a day.
 */
export function formatIsoDate(
  date: IsoDate,
  locale: Locale,
  options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", weekday: "short" },
): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Intl.DateTimeFormat(INTL_LOCALE[locale], { ...options, timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, day, 12)),
  );
}

/** Formats an ISO timestamp (e.g., a brief's createdAt) as a short date and time on this device. */
export function formatTimestamp(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(INTL_LOCALE[locale], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

/** Formats an hour of the day (0–23), e.g. "오후 9시" / "9 PM". */
export function formatHour(hour: number, locale: Locale): string {
  return new Intl.DateTimeFormat(INTL_LOCALE[locale], { hour: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(2000, 0, 1, hour)),
  );
}
