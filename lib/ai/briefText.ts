/**
 * Shared, deterministic wording helpers for briefs (clinic header, mock
 * narratives). Pure. Trends are described only with WindowStats `rateDelta`
 * (per-logged-day rate difference), never raw count deltas (SPEC §11).
 */
import type { Language, WindowStats } from "../domain/types";

export type TrendMarker = keyof WindowStats["constitutionalTrends"]["rateDelta"];
export type TrendDirection = "up" | "down" | "flat";

/** Fixed display order of the constitutional markers. */
export const TREND_MARKERS: readonly TrendMarker[] = [
  "coldHandsFeet",
  "lowerAbdomenCold",
  "digestionGood",
  "sleepGood",
  "bloating",
  "pelvicTwinge",
];

/** |rateDelta| below this (5 percentage points per logged day) reads as "about the same". */
export const TREND_EPSILON = 0.05;

/** ↑ / ↓ / – from a rateDelta; null when either half had no logged days. */
export function trendDirection(rateDelta: number | null): TrendDirection | null {
  if (rateDelta === null) return null;
  if (rateDelta >= TREND_EPSILON) return "up";
  if (rateDelta <= -TREND_EPSILON) return "down";
  return "flat";
}

/** Table labels (clinic header). */
export const TREND_MARKER_LABELS: Record<Language, Record<TrendMarker, string>> = {
  en: {
    coldHandsFeet: "Cold hands/feet (수족냉증)",
    lowerAbdomenCold: "Lower-abdomen coldness (아랫배 냉감)",
    digestionGood: "Good digestion",
    sleepGood: "Good sleep",
    bloating: "Bloating",
    pelvicTwinge: "Pelvic twinge",
  },
  ko: {
    coldHandsFeet: "손발 냉증 (수족냉증)",
    lowerAbdomenCold: "아랫배 냉감",
    digestionGood: "소화 좋음",
    sleepGood: "숙면",
    bloating: "더부룩함",
    pelvicTwinge: "아랫배 찌릿함",
  },
};

/** In-sentence nouns (mock narratives). */
export const TREND_MARKER_PHRASES: Record<Language, Record<TrendMarker, string>> = {
  en: {
    coldHandsFeet: "cold hands and feet",
    lowerAbdomenCold: "lower-abdomen coldness",
    digestionGood: "good digestion",
    sleepGood: "good sleep",
    bloating: "bloating",
    pelvicTwinge: "pelvic twinges",
  },
  ko: {
    coldHandsFeet: "손발 냉증",
    lowerAbdomenCold: "아랫배 냉감",
    digestionGood: "편한 소화",
    sleepGood: "숙면",
    bloating: "더부룩함",
    pelvicTwinge: "아랫배 찌릿함",
  },
};
