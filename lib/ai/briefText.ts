/**
 * Shared, deterministic wording for briefs: clinic header labels, the
 * structured-narrative enums the LLM selects from, and the reviewed ko/en
 * sentence templates TypeScript renders them with. Pure. Trends are described only with WindowStats `rateDelta`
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

/** In-sentence nouns (rendered trend observations). */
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

/* ------------------------------------------------------------------ */
/* Structured brief narratives (SPEC §5.2 Prompt Contract, v5)          */
/* ------------------------------------------------------------------ */
//
// The LLM only SELECTS from the enums below; every user-visible sentence is
// one of these reviewed templates. Nothing the model returns is ever
// inserted as text: a supplement name is rendered only after it was matched
// against the payload's own (sanitized) names.

export const TREND_DIRECTIONS = ["more_often", "less_often", "about_the_same"] as const;
export type TrendChoice = (typeof TREND_DIRECTIONS)[number];

export const ENERGY_LEANINGS = ["low", "steady", "good"] as const;
export type EnergyLeaning = (typeof ENERGY_LEANINGS)[number];

/** Calm, non-medical themes the model may pick from the note snippets (no cycle, pregnancy or medical themes). */
export const NOTE_THEMES = [
  "restful_sleep",
  "lighter_sleep",
  "easier_digestion",
  "heavier_digestion",
  "warmer_hands",
  "colder_hands",
  "steadier_energy",
  "lower_energy",
  "calmer_days",
  "busier_days",
  "warm_meals",
  "gentle_movement",
  "everyday_moments",
] as const;
export type NoteTheme = (typeof NOTE_THEMES)[number];

/** What each theme means (sent to the model in the system prompt). */
export const NOTE_THEME_MEANINGS: Record<NoteTheme, string> = {
  restful_sleep: "restful nights or deep sleep",
  lighter_sleep: "lighter or broken sleep",
  easier_digestion: "digestion that felt easy",
  heavier_digestion: "a heavy or bloated stomach",
  warmer_hands: "warm hands and feet",
  colder_hands: "cold hands and feet",
  steadier_energy: "steady or good energy",
  lower_energy: "tiredness or low energy",
  calmer_days: "calm, easy or relaxed days",
  busier_days: "busy days",
  warm_meals: "warm meals, soups or warm drinks",
  gentle_movement: "walks, stretching or other gentle movement",
  everyday_moments: "everyday moments that fit no other theme",
};

export const CLOSINGS = ["thank_you", "gentle_pace", "be_gentle"] as const;
export type Closing = (typeof CLOSINGS)[number];

export type Observation =
  | { kind: "trend"; marker: TrendMarker; direction: TrendChoice }
  | { kind: "energy"; leaning: EnergyLeaning }
  | { kind: "note_theme"; theme: NoteTheme }
  | { kind: "supplement_logged"; name: string };

export interface BriefSelection {
  observations: Observation[];
  closing?: Closing;
}

/** The selection's direction for a rateDelta: null when either half had no logged days. */
export function trendChoice(rateDelta: number | null): TrendChoice | null {
  const direction = trendDirection(rateDelta);
  if (direction === null) return null;
  return direction === "up" ? "more_often" : direction === "down" ? "less_often" : "about_the_same";
}

/** 이 / 은 after a Hangul syllable with a final consonant, else 가 / 는. Latin endings count as open. */
function hasFinalConsonant(word: string): boolean {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  return code >= 0 && code < 11172 && code % 28 !== 0;
}
export const subjectParticle = (word: string): "이" | "가" => (hasFinalConsonant(word) ? "이" : "가");
export const topicParticle = (word: string): "은" | "는" => (hasFinalConsonant(word) ? "은" : "는");

/** Reviewed sentence templates. Each passes guardNarrative on its own and in any combination. */
export const BRIEF_TEMPLATES = {
  en: {
    opener: {
      weekly_reflection: (d: number, t: number) => `You checked in on ${d} of these ${t} days, and each entry adds to a clearer picture.`,
      hanuiwon_visit: (d: number, t: number) => `For this 한의원 visit, your logs cover ${d} of ${t} days.`,
      obgyn_visit: (d: number, t: number) => `For this OB/GYN visit, your logs cover ${d} of ${t} days.`,
    },
    trend: (marker: TrendMarker, direction: TrendChoice) => {
      const phrase = TREND_MARKER_PHRASES.en[marker];
      if (direction === "about_the_same") return `Across both halves, ${phrase} stayed about the same.`;
      return `In the second half, ${phrase} showed up a little ${direction === "more_often" ? "more" : "less"} often.`;
    },
    energy: {
      steady: "Energy was mostly steady on the days you noted it.",
      good: "Energy felt mostly good on the days you noted it.",
      low: "Energy ran a little low on the days you noted it.",
    } satisfies Record<EnergyLeaning, string>,
    theme: {
      restful_sleep: "You described some restful nights.",
      lighter_sleep: "Some nights felt a little lighter, as you described.",
      easier_digestion: "You described digestion feeling easier on some days.",
      heavier_digestion: "Some days your stomach felt a little heavy, as you described.",
      warmer_hands: "You described your hands and feet feeling warmer on some days.",
      colder_hands: "Some days your hands and feet felt colder, as you described.",
      steadier_energy: "You described steadier energy on some days.",
      lower_energy: "Some days your energy felt lower, as you described.",
      calmer_days: "You described some calm, easy days.",
      busier_days: "Some days felt busier, as you described.",
      warm_meals: "You mentioned warm meals and drinks on some days.",
      gentle_movement: "You mentioned walks or gentle movement on some days.",
      everyday_moments: "Your notes capture everyday moments too.",
    } satisfies Record<NoteTheme, string>,
    supplement: (name: string) => `${name} was logged in this window.`,
    closing: {
      thank_you: "Thanks for sharing how your body felt.",
      gentle_pace: "Any pace that feels right is enough.",
      be_gentle: "Be gentle with yourself.",
    } satisfies Record<Closing, string>,
  },
  ko: {
    opener: {
      weekly_reflection: (d: number, t: number) => `이번 ${t}일 중 ${d}일을 기록했고, 하나하나가 몸의 흐름을 보여 줘요.`,
      hanuiwon_visit: (d: number, t: number) => `이번 한의원 진료를 위해 ${t}일 중 ${d}일의 기록이 모였어요.`,
      obgyn_visit: (d: number, t: number) => `이번 산부인과 진료를 위해 ${t}일 중 ${d}일의 기록이 모였어요.`,
    },
    trend: (marker: TrendMarker, direction: TrendChoice) => {
      const phrase = TREND_MARKER_PHRASES.ko[marker];
      if (direction === "about_the_same") return `${phrase}${topicParticle(phrase)} 전반부와 후반부가 비슷했어요.`;
      return `후반부에는 ${phrase}${subjectParticle(phrase)} 조금 ${direction === "more_often" ? "더 자주" : "덜"} 나타났어요.`;
    },
    energy: {
      steady: "기록한 날의 에너지는 대체로 보통이었어요.",
      good: "기록한 날의 에너지는 대체로 좋았어요.",
      low: "기록한 날의 에너지는 조금 낮은 편이었어요.",
    } satisfies Record<EnergyLeaning, string>,
    theme: {
      restful_sleep: "푹 잔 밤이 메모에 담겨 있어요.",
      lighter_sleep: "잠이 조금 얕았던 밤도 메모에 담겨 있어요.",
      easier_digestion: "소화가 편했던 날이 메모에 담겨 있어요.",
      heavier_digestion: "속이 조금 무거웠던 날도 메모에 담겨 있어요.",
      warmer_hands: "손발이 따뜻했던 날이 메모에 담겨 있어요.",
      colder_hands: "손발이 차가웠던 날도 메모에 담겨 있어요.",
      steadier_energy: "기운이 안정적이었던 날이 메모에 담겨 있어요.",
      lower_energy: "기운이 조금 처졌던 날도 메모에 담겨 있어요.",
      calmer_days: "마음이 편안했던 날이 메모에 담겨 있어요.",
      busier_days: "바빴던 날도 메모에 담겨 있어요.",
      warm_meals: "따뜻한 식사를 했다는 메모가 있었어요.",
      gentle_movement: "산책이나 가벼운 움직임을 했다는 메모가 있었어요.",
      everyday_moments: "일상의 작은 순간도 메모에 담겨 있어요.",
    } satisfies Record<NoteTheme, string>,
    supplement: (name: string) => `이번 기간에 ${name} 기록이 있었어요.`,
    closing: {
      thank_you: "몸의 느낌을 나눠 주셔서 고마워요.",
      gentle_pace: "지금의 속도면 충분해요.",
      be_gentle: "스스로에게 다정하게 대해 주세요.",
    } satisfies Record<Closing, string>,
  },
} as const;

export type BriefTemplateKind = keyof (typeof BRIEF_TEMPLATES)["en"]["opener"];

/** Renders one validated observation from the reviewed templates. */
export function renderObservation(observation: Observation, language: Language): string {
  const t = BRIEF_TEMPLATES[language];
  switch (observation.kind) {
    case "trend":
      return t.trend(observation.marker, observation.direction);
    case "energy":
      return t.energy[observation.leaning];
    case "note_theme":
      return t.theme[observation.theme];
    case "supplement_logged":
      return t.supplement(observation.name);
  }
}
