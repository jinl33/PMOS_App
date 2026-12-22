"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { BriefResponse, Language } from "@/lib/domain/types";
import { formatIsoDate, formatTimestamp } from "../format";
import { useLocale, useStrings } from "../LocaleProvider";
import BriefMarkdown from "./BriefMarkdown";
import { FALLBACK_MODEL_USED } from "./useBriefRequest";

export const PRIMARY_BUTTON =
  "min-h-12 rounded-xl bg-sage px-4 font-medium text-white hover:bg-sage-deep disabled:opacity-50";
export const SECONDARY_BUTTON =
  "min-h-12 rounded-xl border border-card-border bg-card px-4 font-medium text-charcoal hover:border-sage/50 disabled:opacity-50";

/** Card frame. `printHidden` drops the whole card from print; otherwise only its chrome goes. */
export function BriefCardFrame({
  labelledBy,
  printHidden,
  children,
}: {
  labelledBy: string;
  printHidden: boolean;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={labelledBy}
      className={`flex flex-col gap-4 rounded-2xl border border-card-border bg-card p-4 print:gap-2 print:rounded-none print:border-0 print:bg-transparent print:p-0 ${
        printHidden ? "print:hidden" : ""
      }`}
    >
      {children}
    </section>
  );
}

/** Short date span for a brief window, e.g. "12월 16일 – 12월 22일". */
export function useWindowRange() {
  const t = useStrings();
  const { locale } = useLocale();
  return (from: string, to: string) => {
    const short = { month: "short", day: "numeric" } as const;
    return t.briefs.windowRange(formatIsoDate(from, locale, short), formatIsoDate(to, locale, short));
  };
}

export function useLanguageName() {
  const t = useStrings();
  return (language: Language) => (language === "ko" ? t.common.korean : t.common.english);
}

/**
 * The rendered brief: meta line, calm "saved earlier" hint when the server
 * reused a stored brief, the Markdown itself, and the template note.
 */
export function BriefOutput({
  title,
  response,
  busy,
  meta,
  metaPrintable,
  regenerate,
  footer,
}: {
  title: string;
  response: BriefResponse;
  busy: boolean;
  meta: string;
  metaPrintable: boolean;
  /** Regenerate control inside the cached hint (clinic briefs). */
  regenerate?: { label: string; onPress: () => void };
  footer?: ReactNode;
}) {
  const t = useStrings();
  const { locale } = useLocale();
  const { brief, cached } = response;

  return (
    <div className="flex flex-col gap-3 print:gap-2">
      <p className={`text-sm text-stone ${metaPrintable ? "" : "print:hidden"}`}>{meta}</p>
      {cached ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-sage-soft px-3 py-2 print:hidden">
          <p className="text-sm text-charcoal">{t.briefs.cachedHint(formatTimestamp(brief.createdAt, locale))}</p>
          {regenerate ? (
            <button type="button" onClick={regenerate.onPress} disabled={busy} className={SECONDARY_BUTTON}>
              {regenerate.label}
            </button>
          ) : null}
        </div>
      ) : null}
      <article
        lang={brief.language}
        aria-label={t.briefs.documentLabel(title)}
        aria-busy={busy}
        className={busy ? "opacity-60 print:opacity-100" : undefined}
      >
        <BriefMarkdown markdown={brief.contentMd} />
      </article>
      {brief.modelUsed === FALLBACK_MODEL_USED ? (
        <p className="text-xs text-stone print:hidden">{t.briefs.fallbackNote}</p>
      ) : null}
      {footer}
    </div>
  );
}

export type CopyState = "idle" | "copied" | "failed";

/** Clipboard copy with a short-lived confirmation state. */
export function useCopy() {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  async function copy(text: string) {
    if (timer.current) clearTimeout(timer.current);
    let next: CopyState;
    try {
      await navigator.clipboard.writeText(text);
      next = "copied";
    } catch {
      next = "failed";
    }
    setState(next);
    timer.current = setTimeout(() => setState("idle"), 4000);
  }

  function reset() {
    if (timer.current) clearTimeout(timer.current);
    setState("idle");
  }

  return { state, copy, reset };
}

/** Always-mounted live region for a card's progress, error and copy messages. */
export function BriefStatusLine({ message, tone }: { message: string; tone: "calm" | "warn" }) {
  return (
    <p
      role="status"
      className={
        message
          ? tone === "warn"
            ? "rounded-xl border border-terracotta/40 bg-terracotta-soft px-3 py-2 text-sm text-charcoal print:hidden"
            : "text-sm text-stone print:hidden"
          : "sr-only"
      }
    >
      {message}
    </p>
  );
}
