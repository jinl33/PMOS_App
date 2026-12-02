import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_PASSCODE_PLACEHOLDER,
  EnvError,
  getAppEnv,
  getDbEnv,
  getEnv,
  getLoginEnv,
  getSessionEnv,
  getShortcutEnv,
} from "@/lib/server/env";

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
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("env accessors", () => {
  it("parses a complete environment with defaults", () => {
    expect(getEnv()).toEqual({ ...VALID, DATABASE_SSL: "auto" });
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
