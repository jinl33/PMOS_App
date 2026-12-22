"use client";

import { useRef, type KeyboardEvent } from "react";
import { LANGUAGES } from "@/lib/domain/types";
import type { Locale } from "@/lib/i18n/strings";
import { useLocale, useStrings } from "./LocaleProvider";

/**
 * KR / EN switch as an ARIA radiogroup (roving tabindex, arrow keys). Each
 * option is labelled in its own language so either reader can find it.
 */
export default function LanguageToggle({ compact = false }: { compact?: boolean }) {
  const { locale, setLocale } = useLocale();
  const t = useStrings();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  const labels: Record<Locale, string> = { ko: t.common.korean, en: t.common.english };

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const current = LANGUAGES.indexOf(locale);
    const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
    const nextIndex = (current + step + LANGUAGES.length) % LANGUAGES.length;
    setLocale(LANGUAGES[nextIndex]);
    refs.current[nextIndex]?.focus();
  }

  return (
    <div
      role="radiogroup"
      aria-label={t.common.language}
      onKeyDown={onKeyDown}
      className="inline-flex rounded-full border border-card-border bg-card p-1"
    >
      {LANGUAGES.map((option, index) => {
        const selected = option === locale;
        return (
          <button
            key={option}
            ref={(el) => {
              refs.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            lang={option}
            onClick={() => {
              if (!selected) setLocale(option);
            }}
            className={`min-h-12 min-w-12 rounded-full font-medium transition-colors ${
              compact ? "px-3 text-sm" : "px-5 text-base"
            } ${selected ? "bg-sage text-white" : "text-stone hover:text-charcoal"}`}
          >
            {labels[option]}
          </button>
        );
      })}
    </div>
  );
}
