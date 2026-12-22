/**
 * Visual marks for the timeline lanes. Calm palette only: sage for "good",
 * a sage tint for "okay", muted stone for "cold / poor". No red, and no
 * terracotta (reserved for the Day 90+ notice). A day with nothing logged
 * shows nothing at all: no "missed" mark.
 */
import type { BodySignals, CycleSignal, DailyLog, RegimenType } from "@/lib/domain/types";
import type { Dictionary } from "@/lib/i18n/strings";
import { cycleLabel, energyLabel } from "../today/parsedChips";

export type Tone = "good" | "ok" | "low";

const TONE_BG: Record<Tone, string> = {
  good: "bg-sage",
  ok: "bg-sage/40",
  low: "bg-stone/55",
};

export const REGIMEN_BAR: Record<RegimenType, string> = {
  han_yak: "bg-sage",
  western_med: "bg-stone/50",
  supplement: "bg-sage/35",
  acupuncture: "bg-charcoal/30",
};

export function warmthTone(b: BodySignals): Tone | null {
  if (b.cold_hands_feet === true || b.lower_abdomen_cold === true) return "low";
  if (b.cold_hands_feet === false || b.lower_abdomen_cold === false) return "good";
  return null;
}

export function digestionTone(b: BodySignals): Tone | null {
  if (b.digestion === "poor" || b.bloating === true) return "low";
  if (b.digestion === "good") return "good";
  if (b.digestion === "ok") return "ok";
  return null;
}

export function sleepTone(b: BodySignals): Tone | null {
  return b.sleep === "good" ? "good" : b.sleep === "ok" ? "ok" : b.sleep === "poor" ? "low" : null;
}

/** Pill-shaped tone mark; shrinks to a thin strip on narrow (90-day) columns. */
export function ToneMark({ tone }: { tone: Tone | null }) {
  if (!tone) return null;
  return <span className={`block h-3 w-[70%] max-w-3 rounded-full ${TONE_BG[tone]}`} />;
}

/** 한약: 2+ full, 1 tinted, 0 an outline ring, not logged nothing. */
export function HanYakMark({ doses }: { doses: number | null }) {
  if (doses === null) return null;
  if (doses === 0) return <span className="block h-3 w-[70%] max-w-3 rounded-full border border-stone/60" />;
  return <span className={`block h-3 w-[70%] max-w-3 rounded-full ${doses >= 2 ? "bg-sage" : "bg-sage/40"}`} />;
}

/** Energy: a bar whose height grows with the level (1–3). */
export function EnergyMark({ level }: { level: number | null }) {
  if (level === null) return null;
  const height = level === 1 ? "h-1.5" : level === 2 ? "h-2.5" : "h-4";
  return <span className={`block w-[60%] max-w-2.5 rounded-sm bg-sage ${height}`} />;
}

/** Cycle signals: distinct sizes/shapes, all calm tones. */
export function CycleMark({ signal }: { signal: CycleSignal }) {
  switch (signal) {
    case "none":
      return null;
    case "cramps":
      return <span className="block size-2.5 max-w-[80%] rounded-full border-2 border-sage-deep" />;
    case "spotting":
      return <span className="block size-1.5 max-w-[80%] rounded-full bg-charcoal/50" />;
    case "withdrawal_bleed":
      return <span className="block size-2.5 max-w-[80%] rounded-full bg-stone" />;
    case "natural_period":
      return <span className="block size-3.5 max-w-[90%] rounded-full bg-sage-deep" />;
  }
}

/** Screen-reader summary of one day (slider aria-valuetext and drawer). */
export function daySummary(t: Dictionary, log: DailyLog | undefined, supplementName: (name: string) => string): string {
  if (!log) return t.timeline.nothingLogged;
  const parts: string[] = [];
  const quality = (tone: Tone) =>
    tone === "good" ? t.timeline.qualityGood : tone === "ok" ? t.timeline.qualityOk : t.timeline.qualityPoor;
  if (log.hanYakDoses !== null) parts.push(t.parsed.hanYak(log.hanYakDoses));
  if (log.energyLevel !== null) parts.push(t.parsed.energy(energyLabel(t, log.energyLevel)));
  const warmth = warmthTone(log.bodySignals);
  if (warmth) parts.push(`${t.timeline.laneWarmth} ${warmth === "low" ? t.timeline.cool : t.timeline.warm}`);
  const digestion = digestionTone(log.bodySignals);
  if (digestion) parts.push(`${t.timeline.laneDigestion} ${quality(digestion)}`);
  const sleep = sleepTone(log.bodySignals);
  if (sleep) parts.push(`${t.timeline.laneSleep} ${quality(sleep)}`);
  if (log.cycleSignal !== "none") parts.push(cycleLabel(t, log.cycleSignal));
  for (const name of log.supplementsTaken) parts.push(t.parsed.supplement(supplementName(name)));
  return parts.length > 0 ? parts.join(", ") : t.timeline.nothingLogged;
}

/** Compact key explaining the marks in words. */
export function TimelineKey({ t }: { t: Dictionary }) {
  const item = "inline-flex items-center gap-1.5";
  const cell = "inline-flex size-3.5 items-center justify-center";
  return (
    <section aria-label={t.timeline.keyHeading} className="flex flex-col gap-2 text-xs text-stone">
      <h3 className="font-semibold text-charcoal">{t.timeline.keyHeading}</h3>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        <span className={item}>
          <span className={cell} aria-hidden="true"><HanYakMark doses={2} /></span>
          {t.parsed.hanYak(2)}
        </span>
        <span className={item}>
          <span className={cell} aria-hidden="true"><HanYakMark doses={1} /></span>
          {t.parsed.hanYak(1)}
        </span>
        <span className={item}>
          <span className={cell} aria-hidden="true"><HanYakMark doses={0} /></span>
          {t.parsed.hanYak(0)}
        </span>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        <span className={item}>
          <span className={cell} aria-hidden="true"><ToneMark tone="good" /></span>
          {t.timeline.keyBodyGood}
        </span>
        <span className={item}>
          <span className={cell} aria-hidden="true"><ToneMark tone="ok" /></span>
          {t.timeline.keyBodyOk}
        </span>
        <span className={item}>
          <span className={cell} aria-hidden="true"><ToneMark tone="low" /></span>
          {t.timeline.keyBodyLow}
        </span>
        <span className={item}>
          <span className={cell} aria-hidden="true"><EnergyMark level={3} /></span>
          {t.timeline.keyEnergy}
        </span>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {(["cramps", "spotting", "withdrawal_bleed", "natural_period"] as const).map((signal) => (
          <span key={signal} className={item}>
            <span className={cell} aria-hidden="true"><CycleMark signal={signal} /></span>
            {cycleLabel(t, signal)}
          </span>
        ))}
      </div>
    </section>
  );
}
