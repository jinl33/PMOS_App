"use client";

import type { DailyLog, DailyLogPatch, IsoDate } from "@/lib/domain/types";
import type { Dictionary, Locale } from "@/lib/i18n/strings";
import BottomSheet from "../BottomSheet";
import CheckInCard from "../CheckInCard";
import { formatIsoDate } from "../format";
import { StatusToast, type ToastKind } from "../StatusToast";
import SupplementChip from "../SupplementChip";

/**
 * Compact read/edit drawer for one timeline day (SPEC §7). Uses the same tap
 * controls as Today; edits save at once. The day's note is shown read-only.
 */
export default function DayDrawer({
  t,
  locale,
  open,
  date,
  log,
  onClose,
  onStep,
  canPrev,
  canNext,
  onSave,
  toast,
}: {
  t: Dictionary;
  locale: Locale;
  open: boolean;
  date: IsoDate;
  log: DailyLog;
  onClose: () => void;
  onStep: (delta: -1 | 1) => void;
  canPrev: boolean;
  canNext: boolean;
  onSave: (patch: DailyLogPatch) => void;
  toast: { kind: ToastKind; seq: number } | null;
}) {
  const navButton =
    "inline-flex min-h-12 min-w-12 items-center gap-1 rounded-full px-3 text-sm font-medium text-stone hover:bg-mist hover:text-charcoal disabled:opacity-40";
  const notes = (log.rawNote ?? "").split("\n").filter((line) => line.trim() !== "");

  return (
    <BottomSheet open={open} onClose={onClose} title={formatIsoDate(date, locale, { month: "long", day: "numeric", weekday: "short" })}>
      <div className="flex flex-col gap-3">
        <div className="-mx-3 flex items-center justify-between">
          <button type="button" className={navButton} onClick={() => onStep(-1)} disabled={!canPrev}>
            <span aria-hidden="true">‹</span> {t.today.prevDay}
          </button>
          <button type="button" className={navButton} onClick={() => onStep(1)} disabled={!canNext}>
            {t.today.nextDay} <span aria-hidden="true">›</span>
          </button>
        </div>

        <CheckInCard log={log} onSave={onSave} disabled={false} variant="day" />
        <SupplementChip taken={log.supplementsTaken} onChange={(next) => onSave({ supplementsTaken: next })} disabled={false} />

        {notes.length > 0 ? (
          <section className="flex flex-col gap-1 rounded-2xl border border-card-border bg-card p-4">
            <h3 className="text-sm font-semibold text-stone">{t.note.savedNotesHeading}</h3>
            <ul className="flex flex-col gap-1">
              {notes.map((line, index) => (
                <li key={index} className="text-[0.95rem] whitespace-pre-wrap">
                  {line}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <StatusToast toast={toast} savedText={t.timeline.daySaved} errorText={t.timeline.daySaveError} floating={false} />
      </div>
    </BottomSheet>
  );
}
