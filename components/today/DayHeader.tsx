"use client";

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
export function headerTitle(t: Dictionary, state: AmenorrheaState, regimenLabel: string | null): string {
  const label = regimenLabel?.trim() ? regimenLabel.trim() : null;
  const days = state.countSuppressedReason === null ? state.daysWithoutNaturalBleed : null;
  if (days !== null) return label ? t.today.dayWithLabel(days, label) : t.today.dayOnly(days);
  return label ?? t.today.neutralTitle;
}

/** "Today" / "Yesterday" relative to the server's today, else a short date. */
export function relativeDayLabel(t: Dictionary, locale: Locale, date: IsoDate, serverToday: IsoDate): string {
  if (date === serverToday) return t.today.todayLabel;
  if (date === addDays(serverToday, -1)) return t.today.yesterdayLabel;
  return formatIsoDate(date, locale, { month: "short", day: "numeric" });
}

function Chevron({ direction }: { direction: "left" | "right" }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={direction === "left" ? "M10 3.5 5.5 8l4.5 4.5" : "M6 3.5 10.5 8 6 12.5"} />
    </svg>
  );
}

/** Calm Day header + date switcher (‹ Yesterday | Today ›). */
export default function DayHeader({
  t,
  locale,
  date,
  serverToday,
  amenorrheaState,
  regimenLabel,
  onSelectDate,
  disabled,
}: {
  t: Dictionary;
  locale: Locale;
  date: IsoDate;
  serverToday: IsoDate;
  amenorrheaState: AmenorrheaState;
  regimenLabel: string | null;
  onSelectDate: (date: IsoDate) => void;
  disabled: boolean;
}) {
  const prev = addDays(date, -1);
  const next = date < serverToday ? addDays(date, 1) : null;
  const navButton =
    "inline-flex min-h-12 min-w-12 items-center gap-1 rounded-full px-3 text-sm font-medium text-stone transition-colors hover:bg-mist hover:text-charcoal disabled:opacity-50";

  return (
    <header className="flex flex-col gap-2 pt-5 pb-1">
      <h1 className="text-[1.55rem] leading-snug font-semibold text-charcoal">
        {headerTitle(t, amenorrheaState, regimenLabel)}
      </h1>
      <div role="group" aria-label={t.today.dateNavLabel} className="-mx-3 flex items-center justify-between gap-1">
        <button type="button" className={navButton} onClick={() => onSelectDate(prev)} disabled={disabled}>
          <Chevron direction="left" />
          <span>{relativeDayLabel(t, locale, prev, serverToday)}</span>
        </button>
        <p aria-live="polite" className="text-center text-[0.95rem] font-medium text-charcoal">
          {relativeDayLabel(t, locale, date, serverToday)}
          <span className="text-stone"> · {formatIsoDate(date, locale)}</span>
        </p>
        {next ? (
          <button type="button" className={navButton} onClick={() => onSelectDate(next)} disabled={disabled}>
            <span>{relativeDayLabel(t, locale, next, serverToday)}</span>
            <Chevron direction="right" />
          </button>
        ) : (
          <span aria-hidden="true" className="min-w-12 px-3" />
        )}
      </div>
    </header>
  );
}
