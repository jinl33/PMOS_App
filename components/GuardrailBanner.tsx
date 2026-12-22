"use client";

import { useSyncExternalStore } from "react";
import { addDays, isIsoDate } from "@/lib/domain/dates";
import type { IsoDate } from "@/lib/domain/types";
import { useStrings } from "./LocaleProvider";

/** localStorage key holding the first date the banner may show again. */
const HIDDEN_UNTIL_KEY = "pmos_obgyn_nudge_hidden_until";
const CHANGE_EVENT = "pmos:obgyn-nudge";
const HIDE_DAYS = 7;

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function readHiddenUntil(): string | null {
  try {
    return window.localStorage.getItem(HIDDEN_UNTIL_KEY);
  } catch {
    return null;
  }
}

/**
 * Day 90+ OB/GYN nudge (SPEC §4.1, §7): shown only for guardrailLevel
 * 'obgyn_check_nudge'; calm terracotta tint (never red); dismissible for 7 days.
 * Wording is the SPEC sentence with the same deterministic day count as the header.
 */
export default function GuardrailBanner({ days, today }: { days: number; today: IsoDate }) {
  const t = useStrings();
  const hiddenUntil = useSyncExternalStore(subscribe, readHiddenUntil, () => null);
  if (hiddenUntil && isIsoDate(hiddenUntil) && today < hiddenUntil) return null;

  function dismiss() {
    try {
      window.localStorage.setItem(HIDDEN_UNTIL_KEY, addDays(today, HIDE_DAYS));
    } catch {
      // Storage unavailable: nothing to remember; the banner stays.
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }

  return (
    <section
      aria-label={t.banner.label}
      className="flex flex-col gap-3 rounded-2xl border border-terracotta/40 bg-terracotta-soft p-4"
    >
      <div className="flex gap-3">
        <span aria-hidden="true" className="mt-1.5 size-2.5 shrink-0 rounded-full bg-terracotta" />
        <p className="text-[0.95rem] leading-relaxed text-charcoal">{t.banner.obgynNudge(days)}</p>
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          onClick={dismiss}
          className="min-h-12 rounded-full border border-terracotta/50 bg-card/70 px-4 text-sm font-medium text-charcoal hover:bg-card"
        >
          {t.banner.dismiss}
        </button>
      </div>
    </section>
  );
}
