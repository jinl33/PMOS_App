import { afterEach, describe, expect, it, vi } from "vitest";
import { isValidTimeZone, todayInTimeZone } from "@/lib/server/clock";
import { addDays, diffDays, isIsoDate } from "@/lib/server/dates";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("todayInTimeZone", () => {
  it("returns the next calendar day in Asia/Seoul for a late-evening UTC instant", () => {
    const instant = new Date("2026-03-01T15:30:00Z"); // 2026-03-02 00:30 in Seoul (UTC+9)
    expect(todayInTimeZone("Asia/Seoul", instant)).toBe("2026-03-02");
    expect(todayInTimeZone("UTC", instant)).toBe("2026-03-01");
  });

  it("switches exactly at local midnight", () => {
    expect(todayInTimeZone("Asia/Seoul", new Date("2026-12-31T14:59:59Z"))).toBe("2026-12-31");
    expect(todayInTimeZone("Asia/Seoul", new Date("2026-12-31T15:00:00Z"))).toBe("2027-01-01");
  });

  it("returns the previous calendar day west of UTC", () => {
    expect(todayInTimeZone("America/Los_Angeles", new Date("2026-03-02T05:00:00Z"))).toBe("2026-03-01");
  });

  it("does not depend on the host time zone", () => {
    vi.stubEnv("TZ", "Pacific/Kiritimati");
    expect(todayInTimeZone("Asia/Seoul", new Date("2026-03-01T15:30:00Z"))).toBe("2026-03-02");
  });

  it("defaults `now` to the current instant", () => {
    expect(isIsoDate(todayInTimeZone("Asia/Seoul"))).toBe(true);
  });

  it("rejects an unknown IANA zone", () => {
    expect(isValidTimeZone("Asia/Seoul")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus_Mons")).toBe(false);
    expect(() => todayInTimeZone("Mars/Olympus_Mons")).toThrow(RangeError);
  });
});

describe("addDays / diffDays", () => {
  it("crosses month and year boundaries", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
    expect(addDays("2026-12-01", -60)).toBe("2026-10-02");
    expect(addDays("2026-12-01", 0)).toBe("2026-12-01");
  });

  it("handles leap days", () => {
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2028-02-29", 1)).toBe("2028-03-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(addDays("2028-02-29", 365)).toBe("2029-02-28");
    expect(diffDays("2028-03-01", "2028-02-28")).toBe(2);
    expect(diffDays("2027-03-01", "2027-02-28")).toBe(1);
  });

  it("is immune to DST in the host time zone", () => {
    vi.stubEnv("TZ", "America/New_York");
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09"); // US spring-forward day
    expect(addDays("2026-11-01", 1)).toBe("2026-11-02"); // US fall-back day
    expect(diffDays("2026-03-09", "2026-03-07")).toBe(2);
  });

  it("diffDays is today − anchor in whole days (anchor day = Day 0)", () => {
    expect(diffDays("2026-12-01", "2026-12-01")).toBe(0);
    expect(diffDays("2026-12-01", "2026-10-02")).toBe(60);
    expect(diffDays("2026-12-01", "2026-08-31")).toBe(92);
    expect(diffDays("2026-10-02", "2026-12-01")).toBe(-60);
  });

  it("rejects invalid dates and non-integer offsets", () => {
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("2026-1-01")).toBe(false);
    expect(() => addDays("2026-02-30", 1)).toThrow(RangeError);
    expect(() => addDays("2026-02-01", 1.5)).toThrow(RangeError);
    expect(() => diffDays("2026-12-01", "nope")).toThrow(RangeError);
  });
});
