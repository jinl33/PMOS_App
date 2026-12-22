import { addDays } from "@/lib/domain/dates";
import type { AmenorrheaState, IsoDate } from "@/lib/domain/types";
import type { Dictionary, Locale } from "@/lib/i18n/strings";
import { formatIsoDate } from "../format";

/**
 * Header text (SPEC §7, AGENTS.md M4 rule):
 * - count known: "Day N · <label>" (or "Day N" without a label);
 * - count null (no data yet, or an active pill regimen): the label ONLY —
 *   no "Day", no dash, no dangling separator;
 * - both null: a calm neutral title.
 */
export function headerTitle(
  t: Dictionary,
  state: Pick<AmenorrheaState, "daysWithoutNaturalBleed" | "countSuppressedReason">,
  regimenLabel: string | null,
): string {
  const label = regimenLabel?.trim() ? regimenLabel.trim() : null;
  const days = state.countSuppressedReason === null ? state.daysWithoutNaturalBleed : null;
  if (days !== null) return label ? t.today.dayWithLabel(days, label) : t.today.dayOnly(days);
  return label ?? t.today.neutralTitle;
}

/** "Today" / "Yesterday" relative to the device's today, else a short date. */
export function relativeDayLabel(t: Dictionary, locale: Locale, date: IsoDate, today: IsoDate): string {
  if (date === today) return t.today.todayLabel;
  if (date === addDays(today, -1)) return t.today.yesterdayLabel;
  return formatIsoDate(date, locale, { month: "short", day: "numeric" });
}
