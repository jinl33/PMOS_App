/**
 * requirePageUser (lib/auth/page.ts): cookie-only session gate for Server
 * Components. next/headers and next/navigation are mocked; redirect() throws
 * like Next's NEXT_REDIRECT so the call never returns.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken } from "@/lib/auth/session";

const jar = vi.hoisted(() => ({ values: new Map<string, string>() }));
const navigation = vi.hoisted(() => ({
  redirect: vi.fn((url: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${url};307;` });
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (jar.values.has(name) ? { name, value: jar.values.get(name) ?? "" } : undefined),
  })),
}));
vi.mock("next/navigation", () => ({ redirect: navigation.redirect }));

const { requirePageUser } = await import("@/lib/auth/page");

const USER = "00000000-0000-0000-0000-000000000001";
const SECRET = "page-auth-test-session-secret-0123456789abcdef";

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  vi.stubEnv("APP_PASSCODE", "page-auth-test-passphrase");
  vi.stubEnv("DEFAULT_USER_ID", USER);
  vi.stubEnv("SHORTCUT_API_TOKEN", "page-auth-shortcut-token-0123456789abcdef0123456789");
  vi.stubEnv("NODE_ENV", "test");
  jar.values.clear();
  navigation.redirect.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

async function expectRedirect(promise: Promise<string>, location: string) {
  await expect(promise).rejects.toThrow("NEXT_REDIRECT");
  expect(navigation.redirect).toHaveBeenCalledTimes(1);
  expect(navigation.redirect).toHaveBeenCalledWith(location);
}

describe("requirePageUser", () => {
  it("returns the userId for a valid session cookie (no redirect)", async () => {
    jar.values.set("pmos_session", await createSessionToken(USER));
    await expect(requirePageUser("/timeline")).resolves.toBe(USER);
    expect(navigation.redirect).not.toHaveBeenCalled();
  });

  it("production reads __Host-pmos_session", async () => {
    vi.stubEnv("NODE_ENV", "production");
    jar.values.set("__Host-pmos_session", await createSessionToken(USER));
    await expect(requirePageUser("/")).resolves.toBe(USER);
  });

  it("production ignores the plain pmos_session cookie → redirect", async () => {
    vi.stubEnv("NODE_ENV", "production");
    jar.values.set("pmos_session", await createSessionToken(USER));
    await expectRedirect(requirePageUser("/briefs"), "/login?next=%2Fbriefs");
  });

  it("no cookie → redirect to /login?next=<encoded path + search>", async () => {
    await expectRedirect(requirePageUser("/timeline?range=30"), "/login?next=%2Ftimeline%3Frange%3D30");
  });

  it("a forged or tampered cookie → redirect", async () => {
    const token = await createSessionToken(USER);
    jar.values.set("pmos_session", `${token}x`);
    await expectRedirect(requirePageUser("/settings"), "/login?next=%2Fsettings");
  });

  it("an expired cookie → redirect", async () => {
    const old = await createSessionToken(USER, Date.now() - 31 * 24 * 60 * 60 * 1000);
    jar.values.set("pmos_session", old);
    await expectRedirect(requirePageUser("/"), "/login?next=%2F");
  });

  it("a cookie signed with another secret → redirect", async () => {
    const token = await createSessionToken(USER);
    vi.stubEnv("SESSION_SECRET", "a-completely-different-secret-0123456789abcdef");
    jar.values.set("pmos_session", token);
    await expectRedirect(requirePageUser("/"), "/login?next=%2F");
  });

  it.each([
    ["missing nextPath", undefined, "/login?next=%2F"],
    ["empty nextPath", "", "/login?next=%2F"],
    ["absolute URL", "https://evil.example/x", "/login?next=%2F"],
    ["protocol-relative", "//evil.example/x", "/login?next=%2F"],
    ["backslash trick", "/\\evil.example", "/login?next=%2F"],
    ["javascript: scheme", "javascript:alert(1)", "/login?next=%2F"],
  ])("unsafe or missing next (%s) → /login?next=%2F", async (_label, nextPath, location) => {
    await expectRedirect(requirePageUser(nextPath), location);
  });
});
