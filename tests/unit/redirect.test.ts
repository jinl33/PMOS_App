import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/auth/redirect";

const ORIGIN = "http://localhost:3000";

describe("safeNextPath", () => {
  it.each([
    ["backslash host", "/\\evil.example"],
    ["encoded backslash", "/%5Cevil.example"],
    ["encoded backslash (lowercase hex)", "/%5cevil.example"],
    ["encoded tab", "/%09/evil.example"],
    ["literal tab", "/\t/evil.example"],
    ["literal newline", "/\n/evil.example"],
    ["encoded CR", "/%0D/evil.example"],
    ["encoded NUL", "/%00evil"],
    ["DEL", "/\u007fevil"],
    ["protocol-relative", "//evil.example"],
    ["triple slash", "///evil.example"],
    ["absolute https", "https://evil.example"],
    ["absolute same-origin URL", "http://localhost:3000/timeline"],
    ["scheme without slashes", "http:evil.example"],
    ["javascript URL", "javascript:alert(1)"],
    ["encoded double slash", "/%2F%2Fevil.example"],
    ["encoded double slash (lowercase)", "/%2f%2fevil.example"],
    ["dot segment to //", "/.//evil.example"],
    ["encoded dot-dot segment to //", "/%2e%2e//evil.example"],
    ["relative path", "timeline"],
    ["query only", "?next=/"],
    ["malformed percent escape", "/%E0%A4%A"],
    ["lone percent", "/%"],
    ["empty string", ""],
  ])("rejects %s", (_label, raw) => {
    expect(safeNextPath(raw, ORIGIN)).toBe("/");
  });

  it("rejects null and undefined", () => {
    expect(safeNextPath(null, ORIGIN)).toBe("/");
    expect(safeNextPath(undefined, ORIGIN)).toBe("/");
  });

  it.each([
    ["/", "/"],
    ["/timeline?range=30", "/timeline?range=30"],
    ["/briefs#x", "/briefs#x"],
    ["/settings?tab=regimens#push", "/settings?tab=regimens#push"],
    ["/timeline/../briefs", "/briefs"],
    ["/%ED%95%9C%EC%95%BD", "/%ED%95%9C%EC%95%BD"],
  ])("keeps same-origin path %s", (raw, expected) => {
    expect(safeNextPath(raw, ORIGIN)).toBe(expected);
  });

  it("accepts an origin given with a trailing slash", () => {
    expect(safeNextPath("/timeline", "http://localhost:3000/")).toBe("/timeline");
  });

  it("falls back on an unusable origin", () => {
    expect(safeNextPath("/timeline", "not an origin")).toBe("/");
  });

  it("never returns a value starting with // or /\\", () => {
    const attempts = ["//a", "/\\a", "/%2F/a", "/%5C/a", "/./%2Fa", "/.//a", "/..//a", "/a/..//b", "/%2e//a"];
    for (const raw of attempts) {
      const out = safeNextPath(raw, ORIGIN);
      expect(out.startsWith("//")).toBe(false);
      expect(out.startsWith("/\\")).toBe(false);
      expect(new URL(out, ORIGIN).origin).toBe(ORIGIN);
    }
  });
});
