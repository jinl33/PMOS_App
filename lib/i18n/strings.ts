/**
 * KR / EN UI dictionary (Frontend-owned from Milestone 4).
 * Milestone 1 seeds only the login strings used by the minimal /login form.
 */
export type Locale = "ko" | "en";

export const strings = {
  ko: {
    appName: "PMOS 기록",
    login: {
      title: "잠금 해제",
      passcodeLabel: "비밀번호",
      submit: "들어가기",
      submitting: "확인 중…",
      invalid: "비밀번호가 맞지 않아요. 다시 시도해 주세요.",
      networkError: "연결이 불안정해요. 잠시 후 다시 시도해 주세요.",
    },
    home: {
      placeholder: "오늘 화면은 곧 준비됩니다.",
    },
  },
  en: {
    appName: "PMOS Tracker",
    login: {
      title: "Unlock",
      passcodeLabel: "Passcode",
      submit: "Enter",
      submitting: "Checking…",
      invalid: "That passcode didn't match. Please try again.",
      networkError: "Connection hiccup. Please try again in a moment.",
    },
    home: {
      placeholder: "The Today screen is coming soon.",
    },
  },
} as const;

export const DEFAULT_LOCALE: Locale = "ko";
