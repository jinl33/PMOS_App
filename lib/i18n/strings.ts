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
  today: {
    neutralTitle: "하루 기록",
    dayOnly: (n: number) => `Day ${n}`,
    dayWithLabel: (n: number, label: string) => `Day ${n} · ${label}`,
    dateNavLabel: "날짜",
    prevDay: "이전 날",
    nextDay: "다음 날",
    todayLabel: "오늘",
    yesterdayLabel: "어제",
    loadError: "기록을 불러오지 못했어요.",
    saved: "저장됨",
    saveError: "저장하지 못했어요. 한 번 더 눌러 주세요.",
  },
  banner: {
    label: "산부인과 확인 안내",
    obgynNudge: (n: number) =>
      `자연 생리 없이 ${n}일이 지났어요. 지금의 한약 치료를 이어 가면서, 의학 가이드라인은 산부인과에서 간단한 자궁내막 확인을 받아 보시길 권해요.`,
    dismiss: "7일 동안 숨기기",
  },
  checkIn: {
    hanYakLabel: "오늘 한약",
    hanYakNone: "없음",
    hanYakOne: "1포",
    hanYakTwo: "2포",
    hanYakThree: "3포로 기록됨",
    energyLabel: "에너지",
    energyLow: "낮음",
    energySteady: "보통",
    energyGood: "좋음",
    bodyLabel: "몸 느낌",
    bodyHint: "해당하는 것을 모두 골라 주세요.",
    bodyWarmGood: "따뜻함 / 소화 잘됨",
    bodyColdHands: "손발 차가움 (수족냉증)",
    bodyColdBelly: "아랫배 차가움",
    bodyBloated: "더부룩함 / 소화 안됨",
    bodyPoorSleep: "잠을 설침",
    cycleLabel: "주기 신호",
    cycleNone: "없음",
    cycleCramps: "생리통 / 찌릿함",
    cycleSpotting: "소량 출혈",
    cyclePeriod: "생리",
    cycleWithdrawal: "소퇴성 출혈로 기록됨",
  },
  supplements: {
    toggle: "+ 영양제",
    takenSummary: (names: string) => `+ 영양제 · ${names}`,
    panelLabel: "오늘 먹은 영양제",
    hint: "먹은 것만 눌러 두면 돼요.",
    inositol: "이노시톨",
    vitaminD: "비타민 D",
    magnesium: "마그네슘",
    customLabel: "직접 입력",
    customPlaceholder: "영양제 이름",
    add: "추가",
  },
  note: {
    label: "한 줄 메모",
    placeholder: "한 줄 메모... (예: 아침 한약만 먹음, 오후 피곤)",
    submit: "메모 기록",
    submitting: "메모를 정리하는 중…",
    parsedHeading: "메모에서 이렇게 기록했어요",
    parsedHint: "맞지 않는 칩은 눌러서 끌 수 있어요.",
    confirm: "✓ 맞아요",
    confirmed: "확인했어요.",
    nothingParsed: "메모를 저장했어요.",
    fallback: "메모 저장됨 — 원하시면 태그를 직접 눌러 주세요",
    noteFull: "이 날의 메모가 가득 차서 이번 메모는 추가되지 않았어요. 적은 내용은 그대로 있어요.",
    sendError: "메모를 보내지 못했어요. 적은 내용은 그대로 있어요.",
    savedNotesHeading: "이 날의 메모",
  },
  parsed: {
    hanYak: (n: number) => (n === 0 ? "한약 없음" : `한약 ${n}포`),
    energy: (level: string) => `에너지 ${level}`,
    withdrawal: "소퇴성 출혈",
    cycleNone: "주기 신호 없음",
    coldHandsTrue: "손발 차가움",
    coldHandsFalse: "손발 따뜻함",
    coldBellyTrue: "아랫배 차가움",
    coldBellyFalse: "아랫배 따뜻함",
    digestionGood: "소화 잘됨",
    digestionOk: "소화 보통",
    digestionPoor: "소화 안됨",
    sleepGood: "잘 잠",
    sleepOk: "잠 보통",
    sleepPoor: "잠을 설침",
    bloatingTrue: "더부룩함",
    bloatingFalse: "더부룩하지 않음",
    twingeTrue: "아랫배 찌릿함",
    twingeFalse: "찌릿함 없음",
    acneTrue: "피부 트러블",
    acneFalse: "피부 트러블 없음",
    supplement: (name: string) => `영양제 · ${name}`,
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
  today: {
    neutralTitle: "Daily check-in",
    dayOnly: (n: number) => `Day ${n}`,
    dayWithLabel: (n: number, label: string) => `Day ${n} · ${label}`,
    dateNavLabel: "Date",
    prevDay: "Previous day",
    nextDay: "Next day",
    todayLabel: "Today",
    yesterdayLabel: "Yesterday",
    loadError: "This day didn't load.",
    saved: "Saved",
    saveError: "That didn't save. Please tap once more.",
  },
  banner: {
    label: "OB/GYN check reminder",
    obgynNudge: (n: number) =>
      `It has been ${n} days without a natural period. Alongside continuing your current 한약 care, medical guidelines recommend checking in with an OB/GYN for a quick uterine lining check.`,
    dismiss: "Hide for 7 days",
  },
  checkIn: {
    hanYakLabel: "한약 Today",
    hanYakNone: "None",
    hanYakOne: "1 Pouch",
    hanYakTwo: "2 Pouches",
    hanYakThree: "Logged as 3 pouches",
    energyLabel: "Energy",
    energyLow: "Low",
    energySteady: "Steady",
    energyGood: "Good",
    bodyLabel: "Body Feel",
    bodyHint: "Pick any that fit.",
    bodyWarmGood: "Warm / Good Digestion",
    bodyColdHands: "Cold Hands/Feet (수족냉증)",
    bodyColdBelly: "Cold Lower Belly",
    bodyBloated: "Bloated / Poor Digestion",
    bodyPoorSleep: "Poor Sleep",
    cycleLabel: "Cycle Signal",
    cycleNone: "Nothing",
    cycleCramps: "Cramps/Twinge",
    cycleSpotting: "Spotting",
    cyclePeriod: "Period",
    cycleWithdrawal: "Logged as withdrawal bleed",
  },
  supplements: {
    toggle: "+ Supplement",
    takenSummary: (names: string) => `+ Supplement · ${names}`,
    panelLabel: "Supplements taken",
    hint: "Tap only what you took.",
    inositol: "Inositol",
    vitaminD: "Vitamin D",
    magnesium: "Magnesium",
    customLabel: "Custom",
    customPlaceholder: "Supplement name",
    add: "Add",
  },
  note: {
    label: "One-line note",
    placeholder: "One-line note… (e.g., morning pouch only, tired this afternoon)",
    submit: "Log Note",
    submitting: "Reading your note…",
    parsedHeading: "From your note, I logged",
    parsedHint: "Tap any chip that doesn't fit to turn it off.",
    confirm: "✓ Looks right",
    confirmed: "Thanks, confirmed.",
    nothingParsed: "Note saved.",
    fallback: "Note saved — tap tags manually if you'd like",
    noteFull: "This day's note is full, so this one wasn't added. Your text is still here.",
    sendError: "The note didn't send. Your text is still here.",
    savedNotesHeading: "Notes for this day",
  },
  parsed: {
    hanYak: (n: number) => (n === 0 ? "한약: none" : n === 1 ? "한약: 1 pouch" : `한약: ${n} pouches`),
    energy: (level: string) => `Energy: ${level}`,
    withdrawal: "Withdrawal bleed",
    cycleNone: "No cycle signal",
    coldHandsTrue: "Cold hands/feet",
    coldHandsFalse: "Warm hands/feet",
    coldBellyTrue: "Cold lower belly",
    coldBellyFalse: "Warm lower belly",
    digestionGood: "Good digestion",
    digestionOk: "Digestion okay",
    digestionPoor: "Poor digestion",
    sleepGood: "Slept well",
    sleepOk: "Sleep okay",
    sleepPoor: "Poor sleep",
    bloatingTrue: "Bloated",
    bloatingFalse: "Not bloated",
    twingeTrue: "Pelvic twinge",
    twingeFalse: "No twinge",
    acneTrue: "Skin flare",
    acneFalse: "No skin flare",
    supplement: (name: string) => `Supplement: ${name}`,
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
