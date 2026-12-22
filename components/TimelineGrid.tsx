"use client";

import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { diffDays } from "@/lib/domain/dates";
import type { DailyLog, IsoDate, Regimen } from "@/lib/domain/types";
import type { Dictionary, Locale } from "@/lib/i18n/strings";
import { formatIsoDate } from "./format";
import { supplementLabel } from "./SupplementChip";
import {
  CycleMark,
  EnergyMark,
  HanYakMark,
  REGIMEN_BAR,
  ToneMark,
  daySummary,
  digestionTone,
  sleepTone,
  warmthTone,
} from "./timeline/marks";

interface RegimenRow {
  regimen: Regimen;
  start: number;
  end: number;
}

/** Regimens overlapping [days[0], today], clamped to the visible columns. Future dates are ignored. */
export function regimenRows(regimens: readonly Regimen[], days: readonly IsoDate[], today: IsoDate): RegimenRow[] {
  const from = days[0];
  const rows: RegimenRow[] = [];
  for (const regimen of regimens) {
    if (regimen.startedAt > today) continue;
    const endDate = regimen.endedAt && regimen.endedAt < today ? regimen.endedAt : today;
    if (endDate < from) continue;
    rows.push({
      regimen,
      start: Math.max(0, diffDays(regimen.startedAt, from)),
      end: Math.min(days.length - 1, diffDays(endDate, from)),
    });
  }
  return rows;
}

function tickStep(n: number): number {
  return n <= 14 ? 2 : n <= 30 ? 7 : 15;
}

function shortDate(date: IsoDate): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

const ROW = { regimen: "h-9", lane: "h-6", cycle: "h-7", axis: "h-5" } as const;

/**
 * Multi-layer timeline (SPEC §7): regimen bars on top, daily 한약 / energy /
 * warmth / digestion / sleep marks in the middle, cycle signals at the bottom,
 * all on the same date columns.
 *
 * The columns are too narrow to be 48px buttons at 14–90 days, so the whole
 * plot is ONE large control (ARIA slider over the days): tap a column, or use
 * ←/→ (Home/End, PageUp/PageDown = 7 days) to move, Enter/Space to open the
 * day drawer. aria-valuetext reads the selected day's entries aloud.
 */
export default function TimelineGrid({
  t,
  locale,
  days,
  logs,
  regimens,
  today,
  selected,
  onSelect,
  onOpen,
  regimenAction,
}: {
  t: Dictionary;
  locale: Locale;
  days: readonly IsoDate[];
  logs: (date: IsoDate) => DailyLog | undefined;
  regimens: readonly Regimen[];
  today: IsoDate;
  selected: number;
  onSelect: (index: number) => void;
  onOpen: (index: number) => void;
  regimenAction: ReactNode;
}) {
  const n = days.length;
  const rows = regimenRows(regimens, days, today);
  const columns = { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` };
  const pct = (index: number) => `${(index / n) * 100}%`;
  const selectedDate = days[selected];
  const step = tickStep(n);

  function indexFromPointer(event: MouseEvent<HTMLDivElement>): number {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - rect.left) / Math.max(rect.width, 1);
    return Math.min(n - 1, Math.max(0, Math.floor(ratio * n)));
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, number> = {
      ArrowLeft: -1,
      ArrowDown: -1,
      ArrowRight: 1,
      ArrowUp: 1,
      PageDown: -7,
      PageUp: 7,
    };
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen(selected);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      onSelect(event.key === "Home" ? 0 : n - 1);
    } else if (event.key in moves) {
      event.preventDefault();
      onSelect(Math.min(n - 1, Math.max(0, selected + moves[event.key])));
    }
  }

  const lanes: ReadonlyArray<{ key: string; label: string; height: string; render: (log: DailyLog | undefined) => ReactNode }> = [
    { key: "hanyak", label: t.timeline.laneHanYak, height: ROW.lane, render: (log) => <HanYakMark doses={log?.hanYakDoses ?? null} /> },
    { key: "energy", label: t.timeline.laneEnergy, height: ROW.lane, render: (log) => <EnergyMark level={log?.energyLevel ?? null} /> },
    { key: "warmth", label: t.timeline.laneWarmth, height: ROW.lane, render: (log) => <ToneMark tone={log ? warmthTone(log.bodySignals) : null} /> },
    { key: "digestion", label: t.timeline.laneDigestion, height: ROW.lane, render: (log) => <ToneMark tone={log ? digestionTone(log.bodySignals) : null} /> },
    { key: "sleep", label: t.timeline.laneSleep, height: ROW.lane, render: (log) => <ToneMark tone={log ? sleepTone(log.bodySignals) : null} /> },
  ];

  const spanText = (regimen: Regimen) => {
    const ongoing = regimen.endedAt === null || regimen.endedAt >= today;
    return t.timeline.regimenSpan(
      formatIsoDate(regimen.startedAt, locale, { month: "short", day: "numeric" }),
      ongoing ? t.timeline.ongoing : formatIsoDate(regimen.endedAt ?? today, locale, { month: "short", day: "numeric" }),
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 id="timeline-regimens" className="text-base font-semibold">
          {t.timeline.regimensHeading}
        </h2>
        {regimenAction}
      </div>
      {/* Slider contents are presentational for assistive tech, so list the regimens here too. */}
      <ul aria-labelledby="timeline-regimens" className="sr-only">
        {rows.map((row) => (
          <li key={row.regimen.id}>
            {t.regimenTypes[row.regimen.type]}: {row.regimen.label} ({spanText(row.regimen)})
          </li>
        ))}
      </ul>

      <div className="flex rounded-2xl border border-card-border bg-card py-3 pr-3">
        {/* Row labels (same heights as the plot rows). */}
        <div aria-hidden="true" className="flex w-14 shrink-0 flex-col pl-3 text-[11px] font-medium text-stone">
          {rows.length > 0 ? (
            rows.map((row) => (
              <div key={row.regimen.id} className={`${ROW.regimen} flex items-end pb-0.5`}>
                {t.regimenTypesShort[row.regimen.type]}
              </div>
            ))
          ) : (
            <div className={ROW.regimen} />
          )}
          <div className="h-3" />
          {lanes.map((lane) => (
            <div key={lane.key} className={`${lane.height} flex items-center`}>
              {lane.label}
            </div>
          ))}
          <div className={`${ROW.cycle} flex items-center`}>{t.timeline.laneCycle}</div>
          <div className={ROW.axis} />
        </div>

        <div
          role="slider"
          tabIndex={0}
          aria-label={t.timeline.gridLabel}
          aria-valuemin={0}
          aria-valuemax={n - 1}
          aria-valuenow={selected}
          aria-valuetext={`${formatIsoDate(selectedDate, locale)}: ${daySummary(t, logs(selectedDate), (name) => supplementLabel(t, name))}`}
          onKeyDown={onKeyDown}
          onClick={(event) => {
            const index = indexFromPointer(event);
            onSelect(index);
            onOpen(index);
          }}
          className="relative min-h-12 min-w-0 flex-1 cursor-pointer select-none"
        >
          {/* Selected-day column highlight. */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-5 rounded-md bg-sage/10"
            style={{ left: pct(selected), width: `${100 / n}%` }}
          />

          {/* Regimen bars. */}
          {rows.length > 0 ? (
            rows.map((row) => {
              const ongoing = row.regimen.endedAt === null || row.regimen.endedAt >= today;
              // Flat ends mean "continues beyond the visible range" (before the window, or ongoing).
              const roundLeft = row.regimen.startedAt >= days[0] ? "rounded-l-full" : "";
              const roundRight = ongoing ? "" : "rounded-r-full";
              const alignRight = row.start / n > 0.6;
              return (
                <div key={row.regimen.id} aria-hidden="true" className={`relative ${ROW.regimen}`}>
                  <span
                    className="absolute top-0.5 max-w-full truncate text-[11px] font-medium text-charcoal"
                    style={alignRight ? { right: 0 } : { left: pct(row.start) }}
                  >
                    {row.regimen.label}
                  </span>
                  <span
                    className={`absolute bottom-1 h-2.5 ${REGIMEN_BAR[row.regimen.type]} ${roundLeft} ${roundRight}`}
                    style={{ left: pct(row.start), width: `${((row.end - row.start + 1) / n) * 100}%` }}
                  />
                </div>
              );
            })
          ) : (
            <div className={`${ROW.regimen} flex items-center text-xs text-stone`}>
              {regimens.length > 0 ? t.timeline.noRegimensInRange : t.timeline.noRegimens}
            </div>
          )}

          <div aria-hidden="true" className="h-3" />

          {/* Daily lanes. */}
          {lanes.map((lane) => (
            <div key={lane.key} aria-hidden="true" className={`grid ${lane.height}`} style={columns}>
              {days.map((date) => (
                <div key={date} className="flex items-center justify-center">
                  {lane.render(logs(date))}
                </div>
              ))}
            </div>
          ))}

          {/* Cycle signals on the same columns. */}
          <div aria-hidden="true" className={`grid border-t border-card-border ${ROW.cycle}`} style={columns}>
            {days.map((date) => (
              <div key={date} className="flex items-center justify-center">
                <CycleMark signal={logs(date)?.cycleSignal ?? "none"} />
              </div>
            ))}
          </div>

          {/* Date axis. */}
          <div aria-hidden="true" className={`relative ${ROW.axis} text-[10px] text-stone`}>
            {days.map((date, index) => {
              if ((n - 1 - index) % step !== 0) return null;
              const last = index === n - 1;
              const first = index === 0;
              return (
                <span
                  key={date}
                  className="absolute top-1 whitespace-nowrap"
                  style={
                    last
                      ? { right: 0 }
                      : first
                        ? { left: 0 }
                        : { left: `${((index + 0.5) / n) * 100}%`, transform: "translateX(-50%)" }
                  }
                >
                  {shortDate(date)}
                </span>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
