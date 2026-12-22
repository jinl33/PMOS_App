"use client";

import { useId, useState, type FormEvent } from "react";
import { SUPPLEMENT_TAG_MAX_CHARS, SUPPLEMENTS_MAX_PER_DAY } from "@/lib/domain/types";
import type { Dictionary } from "@/lib/i18n/strings";
import { useStrings } from "./LocaleProvider";
import ToggleChip from "./ToggleChip";
import { hasName, sameName } from "./today/logPatch";

/** Quick tags (SPEC §7). Stored under one canonical name so KR/EN switching never splits a supplement. */
const QUICK_TAGS = [
  { name: "Inositol", key: "inositol" },
  { name: "Vitamin D", key: "vitaminD" },
  { name: "Magnesium", key: "magnesium" },
] as const;

export function supplementLabel(t: Dictionary, name: string): string {
  const quick = QUICK_TAGS.find((tag) => sameName(tag.name, name));
  return quick ? t.supplements[quick.key] : name;
}

/**
 * Optional "+ Supplement" chip (SPEC §1, §7): collapsed by default, so there is
 * never an unchecked daily supplement list on Today. Expanding shows quick
 * tags to tap only on days taken, plus a custom entry.
 */
export default function SupplementChip({
  taken,
  onChange,
  disabled,
}: {
  taken: readonly string[];
  onChange: (next: string[]) => void;
  disabled: boolean;
}) {
  const t = useStrings();
  const ids = useId();
  const panelId = `${ids}-panel`;
  const customId = `${ids}-custom`;
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");

  const customTaken = taken.filter((name) => !QUICK_TAGS.some((tag) => sameName(tag.name, name)));
  const summary = taken.map((name) => supplementLabel(t, name)).join(", ");
  const trimmed = custom.trim();
  const canAdd =
    trimmed.length > 0 && !hasName(taken, trimmed) && taken.length < SUPPLEMENTS_MAX_PER_DAY && !disabled;

  function toggle(name: string) {
    onChange(hasName(taken, name) ? taken.filter((item) => !sameName(item, name)) : [...taken, name]);
  }

  function addCustom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canAdd) return;
    onChange([...taken, trimmed]);
    setCustom("");
  }

  return (
    <div className="flex flex-col gap-3">
      <div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
          className={`inline-flex min-h-12 max-w-full items-center rounded-full border px-4 text-[0.95rem] font-medium transition-colors ${
            taken.length > 0 ? "border-sage bg-sage-soft text-sage-deep" : "border-dashed border-card-border bg-card text-stone hover:text-charcoal"
          }`}
        >
          <span className="truncate">{taken.length > 0 ? t.supplements.takenSummary(summary) : t.supplements.toggle}</span>
        </button>
      </div>
      {open ? (
        <section
          id={panelId}
          aria-label={t.supplements.panelLabel}
          className="flex flex-col gap-3 rounded-2xl border border-card-border bg-card p-4"
        >
          <p className="text-sm text-stone">{t.supplements.hint}</p>
          <div role="group" aria-label={t.supplements.panelLabel} className="flex flex-wrap gap-2">
            {QUICK_TAGS.map((tag) => (
              <ToggleChip key={tag.name} pressed={hasName(taken, tag.name)} disabled={disabled} onToggle={() => toggle(tag.name)}>
                {t.supplements[tag.key]}
              </ToggleChip>
            ))}
            {customTaken.map((name) => (
              <ToggleChip key={name} pressed disabled={disabled} onToggle={() => toggle(name)}>
                {name}
              </ToggleChip>
            ))}
          </div>
          <form onSubmit={addCustom} className="flex flex-col gap-2">
            <label htmlFor={customId} className="text-sm font-medium text-stone">
              {t.supplements.customLabel}
            </label>
            <div className="flex gap-2">
              <input
                id={customId}
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                maxLength={SUPPLEMENT_TAG_MAX_CHARS}
                placeholder={t.supplements.customPlaceholder}
                disabled={disabled}
                className="min-h-12 min-w-0 flex-1 rounded-xl border border-card-border bg-alabaster px-3 text-base outline-none focus:border-sage focus:bg-card"
              />
              <button
                type="submit"
                disabled={!canAdd}
                className="min-h-12 min-w-16 rounded-xl bg-sage px-4 font-medium text-white hover:bg-sage-deep disabled:opacity-50"
              >
                {t.supplements.add}
              </button>
            </div>
          </form>
        </section>
      ) : null}
    </div>
  );
}
