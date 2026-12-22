/**
 * KR / EN UI dictionary (SPEC §7, AGENTS.md UI rules). Every user-facing string
 * lives here. `ko` is the reference shape; `en` is typed as `Dictionary`, so a
 * missing or extra key in either language is a compile error (KR/EN parity).
 *
 * Interpolated strings are functions. Never pass a dictionary from a Server
 * Component to a Client Component as a prop (functions do not serialize): pass
 * the `Locale` and index `strings[locale]` on the client.
 *
 * Tone (zero-guilt): no "late", no streaks, no alarm, no pregnancy prompts,
 * no pressure to log. Missing days are simply not shown.
 */
import type { Language } from "@/lib/domain/types";

export type Locale = Language;

const ko = {
  appName: "PMOS 기록",
  common: {
    language: "언어",
    korean: "한국어",
    english: "English",
    retry: "다시 시도",
    close: "닫기",
    loading: "불러오는 중…",
  },
  nav: {
    label: "주요 메뉴",
    today: "오늘",
    timeline: "타임라인",
    briefs: "브리핑",
    settings: "설정",
  },
  login: {
    title: "잠금 해제",
    subtitle: "오늘의 몸을 가볍게 기록하는 공간이에요.",
    passcodeLabel: "비밀번호",
    submit: "들어가기",
    submitting: "확인 중…",
    invalid: "비밀번호가 맞지 않아요. 다시 시도해 주세요.",
    networkError: "연결이 불안정해요. 잠시 후 다시 시도해 주세요.",
    rememberHint: "이 기기에서는 30일 동안 로그인 상태가 유지돼요.",
  },
  error: {
    title: "화면을 불러오지 못했어요",
    body: "잠시 후 다시 시도해 주세요.",
  },
  home: {
    placeholder: "오늘 화면은 곧 준비됩니다.",
  },
  timeline: {
    title: "타임라인",
    placeholder: "타임라인 화면은 곧 준비됩니다.",
  },
  briefs: {
    title: "브리핑",
    placeholder: "브리핑 화면은 곧 준비됩니다.",
  },
  settings: {
    title: "설정",
    languageHeading: "화면 언어",
    languageHint: "이 기기에서 바로 바뀌어요.",
    placeholder: "나머지 설정은 곧 준비됩니다.",
  },
} as const;

/** Same keys as `ko`, with every leaf widened to `string` (or a function returning one). */
type Widen<T> = T extends string
  ? string
  : T extends (...args: infer A) => string
    ? (...args: A) => string
    : { readonly [K in keyof T]: Widen<T[K]> };

export type Dictionary = Widen<typeof ko>;

const en: Dictionary = {
  appName: "PMOS Tracker",
  common: {
    language: "Language",
    korean: "한국어",
    english: "English",
    retry: "Try again",
    close: "Close",
    loading: "Loading…",
  },
  nav: {
    label: "Main",
    today: "Today",
    timeline: "Timeline",
    briefs: "Briefs",
    settings: "Settings",
  },
  login: {
    title: "Unlock",
    subtitle: "A calm place to note how your body feels today.",
    passcodeLabel: "Passcode",
    submit: "Enter",
    submitting: "Checking…",
    invalid: "That passcode didn't match. Please try again.",
    networkError: "Connection hiccup. Please try again in a moment.",
    rememberHint: "This device stays signed in for 30 days.",
  },
  error: {
    title: "This screen didn't load",
    body: "Please try again in a moment.",
  },
  home: {
    placeholder: "The Today screen is coming soon.",
  },
  timeline: {
    title: "Timeline",
    placeholder: "The Timeline screen is coming soon.",
  },
  briefs: {
    title: "Briefs",
    placeholder: "The Briefs screen is coming soon.",
  },
  settings: {
    title: "Settings",
    languageHeading: "Display language",
    languageHint: "Switches right away on this device.",
    placeholder: "More settings are coming soon.",
  },
};

export const strings: Readonly<Record<Locale, Dictionary>> = { ko, en };

/** SPEC default UI language (matches generated_briefs.language DEFAULT 'ko'). */
export const DEFAULT_LOCALE: Locale = "ko";
