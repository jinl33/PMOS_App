"use client";

import { addDays } from "@/lib/domain/dates";
import type { AmenorrheaState, IsoDate } from "@/lib/domain/types";
import type { Dictionary, Locale } from "@/lib/i18n/strings";
import { formatIsoDate } from "../format";
import { headerTitle, relativeDayLabel } from "./headerTitle";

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
  today,
  amenorrheaState,
  regimenLabel,
  onSelectDate,
  disabled,
}: {
  t: Dictionary;
  locale: Locale;
  date: IsoDate;
  today: IsoDate;
  amenorrheaState: AmenorrheaState;
  regimenLabel: string | null;
  onSelectDate: (date: IsoDate) => void;
  disabled: boolean;
}) {
  const prev = addDays(date, -1);
  const next = date < today ? addDays(date, 1) : null;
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
          <span>{relativeDayLabel(t, locale, prev, today)}</span>
        </button>
        <p aria-live="polite" className="text-center text-[0.95rem] font-medium text-charcoal">
          {relativeDayLabel(t, locale, date, today)}
          <span className="text-stone"> · {formatIsoDate(date, locale)}</span>
        </p>
        {next ? (
          <button type="button" className={navButton} onClick={() => onSelectDate(next)} disabled={disabled}>
            <span>{relativeDayLabel(t, locale, next, today)}</span>
            <Chevron direction="right" />
          </button>
        ) : (
          <span aria-hidden="true" className="min-w-12 px-3" />
        )}
      </div>
    </header>
  );
}
