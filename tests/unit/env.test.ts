import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_PASSCODE_PLACEHOLDER,
  EnvError,
  getAppEnv,
  getDbEnv,
  getEnv,
  getLlmEnv,
  getLoginEnv,
  getOriginEnv,
  getSessionEnv,
  getShortcutEnv,
} from "@/lib/server/env";

const LLM_KEYS = [
  "LLM_PROVIDER",
  "GEMINI_API_KEY",
  "GEMINI_MODEL",
  "OLLAMA_BASE_URL",
  "OLLAMA_MODEL",
  "LLM_TIMEOUT_PARSE_MS",
  "LLM_TIMEOUT_BRIEF_MS",
  "APP_ORIGIN",
] as const;

const LLM_DEFAULTS = {
  LLM_PROVIDER: "mock",
  GEMINI_API_KEY: null,
  GEMINI_MODEL: "gemini-2.5-flash",
  OLLAMA_BASE_URL: "http://localhost:11434",
  OLLAMA_MODEL: "qwen2.5:7b-instruct",
  LLM_TIMEOUT_PARSE_MS: 12000,
  LLM_TIMEOUT_BRIEF_MS: 25000,
};

const VALID = {
  DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/pmos_tracker",
  APP_PASSCODE: "correct horse battery",
  SESSION_SECRET: "x".repeat(64),
  DEFAULT_USER_ID: "00000000-0000-0000-0000-000000000001",
  APP_TIMEZONE: "Asia/Seoul",
  SHORTCUT_API_TOKEN: "t".repeat(64),
};

beforeEach(() => {
  for (const [key, value] of Object.entries(VALID)) vi.stubEnv(key, value);
  vi.stubEnv("DATABASE_SSL", undefined);
  // Isolate from the developer shell: every LLM/origin variable starts unset.
  for (const key of LLM_KEYS) vi.stubEnv(key, undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("env accessors", () => {
  it("parses a complete environment with defaults", () => {
    expect(getEnv()).toEqual({ ...VALID, DATABASE_SSL: "auto", ...LLM_DEFAULTS, APP_ORIGIN: null });
  });

  it("LLM env: defaults, normalization, and bounded timeouts", () => {
    expect(getLlmEnv()).toEqual(LLM_DEFAULTS);
    vi.stubEnv("LLM_PROVIDER", " Gemini ");
    vi.stubEnv("GEMINI_API_KEY", "k".repeat(39));
    vi.stubEnv("OLLAMA_BASE_URL", "http://127.0.0.1:11434///");
    vi.stubEnv("LLM_TIMEOUT_PARSE_MS", "5000");
    expect(getLlmEnv()).toMatchObject({
      LLM_PROVIDER: "gemini",
      GEMINI_API_KEY: "k".repeat(39),
      OLLAMA_BASE_URL: "http://127.0.0.1:11434",
      LLM_TIMEOUT_PARSE_MS: 5000,
    });
    vi.stubEnv("LLM_PROVIDER", "openai");
    expect(() => getLlmEnv()).toThrow(/LLM_PROVIDER/);
    vi.stubEnv("LLM_PROVIDER", "mock");
    for (const bad of ["999", "120001", "1.5", "abc"]) {
      vi.stubEnv("LLM_TIMEOUT_BRIEF_MS", bad);
      expect(() => getLlmEnv()).toThrow(/LLM_TIMEOUT_BRIEF_MS/);
    }
  });

  it("LLM env errors never echo the Gemini key", () => {
    vi.stubEnv("GEMINI_API_KEY", "secret-gemini-key-value");
    vi.stubEnv("LLM_TIMEOUT_PARSE_MS", "1");
    let message = "";
    try {
      getLlmEnv();
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/LLM_TIMEOUT_PARSE_MS/);
    expect(message).not.toContain("secret-gemini-key-value");
  });

  it("APP_ORIGIN is optional and normalized to an origin", () => {
    expect(getOriginEnv()).toEqual({ APP_ORIGIN: null });
    vi.stubEnv("APP_ORIGIN", "https://pmos.example.com/some/path?q=1");
    expect(getOriginEnv()).toEqual({ APP_ORIGIN: "https://pmos.example.com" });
    vi.stubEnv("APP_ORIGIN", "ftp://pmos.example.com");
    expect(() => getOriginEnv()).toThrow(/APP_ORIGIN/);
  });

  it("applies defaults for blank DATABASE_SSL and APP_TIMEZONE", () => {
    vi.stubEnv("DATABASE_SSL", "");
    vi.stubEnv("APP_TIMEZONE", "");
    expect(getDbEnv().DATABASE_SSL).toBe("auto");
    expect(getAppEnv().APP_TIMEZONE).toBe("Asia/Seoul");
  });

  it("re-validates when a value changes (memo keyed on raw values)", () => {
    expect(getDbEnv().DATABASE_SSL).toBe("auto");
    vi.stubEnv("DATABASE_SSL", "TRUE");
    expect(getDbEnv().DATABASE_SSL).toBe("true");
  });

  it("db scripts do not need APP_PASSCODE or SESSION_SECRET", () => {
    vi.stubEnv("APP_PASSCODE", "");
    vi.stubEnv("SESSION_SECRET", undefined);
    expect(getDbEnv().DATABASE_URL).toBe(VALID.DATABASE_URL);
    expect(getAppEnv().DEFAULT_USER_ID).toBe(VALID.DEFAULT_USER_ID);
    expect(() => getLoginEnv()).toThrow(/APP_PASSCODE is required/);
  });

  it("rejects the published .env.example passcode placeholder without echoing it", () => {
    expect(APP_PASSCODE_PLACEHOLDER).toBe("change-me-at-least-8-chars");
    vi.stubEnv("APP_PASSCODE", APP_PASSCODE_PLACEHOLDER);
    for (const accessor of [getLoginEnv, getSessionEnv, getEnv]) {
      expect(accessor).toThrow(EnvError);
      expect(accessor).toThrow(/APP_PASSCODE must be changed from the \.env\.example placeholder/);
      expect(accessor).not.toThrow(new RegExp(APP_PASSCODE_PLACEHOLDER));
    }
    // DB scripts are unaffected.
    expect(getDbEnv().DATABASE_URL).toBe(VALID.DATABASE_URL);
  });

  it("session env includes APP_PASSCODE (part of the cookie key)", () => {
    expect(getSessionEnv()).toEqual({
      SESSION_SECRET: VALID.SESSION_SECRET,
      APP_PASSCODE: VALID.APP_PASSCODE,
      DEFAULT_USER_ID: VALID.DEFAULT_USER_ID,
    });
    vi.stubEnv("APP_PASSCODE", undefined);
    expect(getSessionEnv).toThrow(/APP_PASSCODE is required/);
  });

  it("treats a short or empty SHORTCUT_API_TOKEN as disabled (null)", () => {
    vi.stubEnv("SHORTCUT_API_TOKEN", "t".repeat(31));
    expect(getShortcutEnv().SHORTCUT_API_TOKEN).toBeNull();
    vi.stubEnv("SHORTCUT_API_TOKEN", "");
    expect(getShortcutEnv().SHORTCUT_API_TOKEN).toBeNull();
  });

  it.each([
    ["DATABASE_URL", undefined, /DATABASE_URL is required/],
    ["DATABASE_SSL", "maybe", /DATABASE_SSL/],
    ["SESSION_SECRET", "leaky-secret-value", /SESSION_SECRET must be at least 32 characters/],
    ["DEFAULT_USER_ID", "not-a-uuid-leak", /DEFAULT_USER_ID must be a UUID/],
    ["APP_TIMEZONE", "Mars/Olympus_Mons", /APP_TIMEZONE must be a valid IANA time zone/],
  ])("rejects invalid %s without echoing the value", (key, value, pattern) => {
    vi.stubEnv(key, value);
    let error: unknown;
    try {
      getEnv();
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(EnvError);
    expect((error as Error).message).toMatch(pattern);
    if (value) expect((error as Error).message).not.toContain(value);
  });
});
