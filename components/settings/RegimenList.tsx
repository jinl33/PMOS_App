"use client";

import { isRegimenActiveOn } from "@/lib/domain/regimens";
import type { IsoDate, Regimen } from "@/lib/domain/types";
import type { Dictionary, Locale } from "@/lib/i18n/strings";
import { formatIsoDate } from "../format";

const LONG_DATE = { year: "numeric", month: "short", day: "numeric" } as const;

/** Active regimens first (newest start first), then closed ones (latest end first). */
export function sortRegimens(regimens: readonly Regimen[], today: IsoDate): Regimen[] {
  const active = regimens.filter((r) => isRegimenActiveOn(r, today) || (r.endedAt === null && r.startedAt > today));
  const closed = regimens.filter((r) => !active.includes(r));
  active.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || a.label.localeCompare(b.label));
  closed.sort(
    (a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? "") || b.startedAt.localeCompare(a.startedAt),
  );
  return [...active, ...closed];
}

/** Every regimen with its dates, clinic and tags; each row has an Edit button (no delete). */
export default function RegimenList({
  t,
  locale,
  regimens,
  today,
  onEdit,
  labelledBy,
}: {
  t: Dictionary;
  locale: Locale;
  regimens: readonly Regimen[];
  today: IsoDate;
  onEdit: (regimen: Regimen) => void;
  labelledBy: string;
}) {
  if (regimens.length === 0) return <p className="text-sm text-stone">{t.settings.noRegimens}</p>;

  return (
    <ul aria-labelledby={labelledBy} className="flex flex-col divide-y divide-card-border">
      {sortRegimens(regimens, today).map((regimen) => {
        const span =
          regimen.endedAt === null
            ? t.settings.since(formatIsoDate(regimen.startedAt, locale, LONG_DATE))
            : t.settings.span(
                formatIsoDate(regimen.startedAt, locale, LONG_DATE),
                formatIsoDate(regimen.endedAt, locale, LONG_DATE),
              );
        return (
          <li key={regimen.id} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
            <div className="flex min-w-0 flex-col gap-1">
              <p className="font-semibold break-words text-charcoal">{regimen.label}</p>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="rounded-full bg-sage-soft px-2 py-0.5 text-sage-deep">
                  {t.regimenTypesShort[regimen.type]}
                </span>
                {regimen.isBaselinePillStop ? (
                  <span className="rounded-full bg-mist px-2 py-0.5 text-stone">{t.settings.pillBadge}</span>
                ) : null}
              </div>
              <p className="text-sm text-stone">{span}</p>
              {regimen.clinicName ? <p className="text-sm break-words text-stone">{regimen.clinicName}</p> : null}
              {regimen.focusTags.length > 0 ? (
                <ul className="flex flex-wrap gap-1.5">
                  {regimen.focusTags.map((tag) => (
                    <li key={tag} className="rounded-full border border-card-border px-2 py-0.5 text-xs text-charcoal">
                      {tag}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => onEdit(regimen)}
              aria-haspopup="dialog"
              aria-label={t.settings.editLabel(regimen.label)}
              className="min-h-12 min-w-16 shrink-0 rounded-xl border border-card-border bg-card px-3 text-sm font-medium text-charcoal hover:border-sage/50"
            >
              {t.settings.edit}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
