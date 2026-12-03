import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addDays,
  assertIsoDate,
  compareIsoDate,
  diffDays,
  isIsoDate,
  isWithin,
  maxIsoDate,
  minIsoDate,
} from "@/lib/domain/dates";
import * as serverDates from "@/lib/server/dates";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("lib/server/dates re-export", () => {
  it("re-exports the exact domain helpers (existing importers keep working)", () => {
    expect(serverDates.addDays).toBe(addDays);
    expect(serverDates.diffDays).toBe(diffDays);
    expect(serverDates.isIsoDate).toBe(isIsoDate);
  });
});

describe("isIsoDate / assertIsoDate", () => {
  it("accepts real calendar dates in strict YYYY-MM-DD form", () => {
    for (const d of ["2026-12-01", "2028-02-29", "1900-01-01", "2999-12-31", "2026-01-31"]) {
      expect(isIsoDate(d)).toBe(true);
      expect(() => assertIsoDate(d)).not.toThrow();
    }
  });

  it("rejects malformed strings", () => {
    for (const d of ["", "2026-1-01", "2026-01-1", "26-01-01", "2026/01/01", "2026-01-01T00:00:00Z", " 2026-01-01", "abcd-ef-gh"]) {
      expect(isIsoDate(d)).toBe(false);
      expect(() => assertIsoDate(d)).toThrow(RangeError);
    }
  });

  it("rejects impossible calendar dates (year, month and day roll-over)", () => {
    // Year mismatch: Date.UTC maps years 0–99 to 19xx; month 13 rolls into the next year.
    expect(isIsoDate("0050-01-01")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("2026-00-10")).toBe(false);
    // Month mismatch: the day overflows into the next/previous month.
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2027-02-29")).toBe(false);
    expect(isIsoDate("2026-04-31")).toBe(false);
    expect(isIsoDate("2026-03-00")).toBe(false);
    expect(() => assertIsoDate("2026-02-30")).toThrow(RangeError);
  });

  it("enforces IsoDateSchema's 1900-01-01 … 2999-12-31 range", () => {
    for (const d of ["1899-12-31", "1800-06-01", "0000-01-01", "3000-01-01", "9999-12-31"]) {
      expect(isIsoDate(d)).toBe(false);
      expect(() => assertIsoDate(d)).toThrow(RangeError);
    }
    expect(isIsoDate("1900-01-01")).toBe(true);
    expect(isIsoDate("2999-12-31")).toBe(true);
    expect(serverDates.isIsoDate("3000-01-01")).toBe(false);
  });

  it("throws a value-free message", () => {
    expect(() => assertIsoDate("2026-9-05")).toThrow(/^Invalid IsoDate: expected YYYY-MM-DD$/);
  });
});

describe("addDays", () => {
  it("crosses month and year boundaries in both directions", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
    expect(addDays("2026-12-01", -60)).toBe("2026-10-02");
    expect(addDays("2026-12-01", -92)).toBe("2026-08-31");
    expect(addDays("2026-12-01", 0)).toBe("2026-12-01");
  });

  it("handles leap days", () => {
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2028-02-29", 1)).toBe("2028-03-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(addDays("2028-02-29", 365)).toBe("2029-02-28");
    expect(addDays("2100-02-28", 1)).toBe("2100-03-01"); // 2100 is not a leap year
    expect(addDays("2000-02-28", 1)).toBe("2000-02-29"); // 2000 is
  });

  it("is immune to DST and the host time zone", () => {
    vi.stubEnv("TZ", "America/New_York");
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
    expect(addDays("2026-11-01", 1)).toBe("2026-11-02");
    vi.stubEnv("TZ", "Pacific/Kiritimati");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("validates its input range but not its output (empty-range arithmetic at the bounds)", () => {
    expect(addDays("1900-01-01", -1)).toBe("1899-12-31");
    expect(addDays("2999-12-31", 1)).toBe("3000-01-01");
    expect(() => addDays("1899-12-31", 1)).toThrow(RangeError);
    expect(() => addDays("3000-01-01", -1)).toThrow(RangeError);
  });

  it("throws RangeError when the result leaves 4-digit years", () => {
    expect(() => addDays("2026-01-01", 3_000_000)).toThrow(RangeError); // year > 9999
    expect(() => addDays("2026-01-01", -800_000)).toThrow(RangeError); // year < 0
    expect(() => addDays("2026-01-01", 1e9)).toThrow(RangeError); // beyond the JS Date range
    expect(addDays("1900-01-01", -693_961)).toBe("0000-01-01"); // 693_595 days to 0001-01-01 + 366 (year 0 is leap)
  });

  it("throws RangeError for invalid dates and non-integer offsets", () => {
    expect(() => addDays("2026-02-30", 1)).toThrow(RangeError);
    expect(() => addDays("nope", 1)).toThrow(RangeError);
    expect(() => addDays("2026-02-01", 1.5)).toThrow(RangeError);
    expect(() => addDays("2026-02-01", Number.NaN)).toThrow(RangeError);
    expect(() => addDays("2026-02-01", Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe("diffDays", () => {
  it("is to − from in whole calendar days (anchor day = Day 0)", () => {
    expect(diffDays("2026-12-01", "2026-12-01")).toBe(0);
    expect(diffDays("2026-12-01", "2026-10-02")).toBe(60);
    expect(diffDays("2026-12-01", "2026-08-31")).toBe(92);
    expect(diffDays("2026-10-02", "2026-12-01")).toBe(-60);
  });

  it("counts Feb 29 in leap years only", () => {
    expect(diffDays("2028-03-01", "2028-02-28")).toBe(2);
    expect(diffDays("2027-03-01", "2027-02-28")).toBe(1);
    expect(diffDays("2029-01-01", "2028-01-01")).toBe(366);
    expect(diffDays("2028-01-01", "2027-01-01")).toBe(365);
  });

  it("is immune to DST in the host time zone", () => {
    vi.stubEnv("TZ", "America/New_York");
    expect(diffDays("2026-03-09", "2026-03-07")).toBe(2);
    expect(diffDays("2026-11-02", "2026-10-31")).toBe(2);
  });

  it("throws RangeError for invalid input on either side", () => {
    expect(() => diffDays("2026-12-01", "nope")).toThrow(RangeError);
    expect(() => diffDays("2026-13-01", "2026-12-01")).toThrow(RangeError);
  });

  it("throws RangeError for out-of-range input on either side", () => {
    expect(() => diffDays("3000-01-01", "2026-01-01")).toThrow(RangeError);
    expect(() => diffDays("2026-01-01", "1899-12-31")).toThrow(RangeError);
    expect(diffDays("2999-12-31", "1900-01-01")).toBe(401_766);
  });

  it("round-trips with addDays", () => {
    for (const n of [-400, -60, -1, 0, 1, 29, 366]) {
      expect(diffDays(addDays("2028-02-29", n), "2028-02-29")).toBe(n);
    }
  });
});

describe("compareIsoDate", () => {
  it("orders chronologically and works as a sort comparator", () => {
    expect(compareIsoDate("2026-01-01", "2026-01-02")).toBe(-1);
    expect(compareIsoDate("2026-01-02", "2026-01-01")).toBe(1);
    expect(compareIsoDate("2026-01-01", "2026-01-01")).toBe(0);
    expect(["2027-01-01", "2026-12-31", "2026-02-01", "2026-12-31"].sort(compareIsoDate)).toEqual([
      "2026-02-01",
      "2026-12-31",
      "2026-12-31",
      "2027-01-01",
    ]);
  });
});

describe("maxIsoDate / minIsoDate", () => {
  it("treat null as 'no date'", () => {
    expect(maxIsoDate(null, null)).toBeNull();
    expect(minIsoDate(null, null)).toBeNull();
    expect(maxIsoDate(null, "2026-01-01")).toBe("2026-01-01");
    expect(maxIsoDate("2026-01-01", null)).toBe("2026-01-01");
    expect(minIsoDate(null, "2026-01-01")).toBe("2026-01-01");
    expect(minIsoDate("2026-01-01", null)).toBe("2026-01-01");
  });

  it("pick the later / earlier date regardless of argument order", () => {
    expect(maxIsoDate("2026-01-01", "2026-03-01")).toBe("2026-03-01");
    expect(maxIsoDate("2026-03-01", "2026-01-01")).toBe("2026-03-01");
    expect(maxIsoDate("2026-03-01", "2026-03-01")).toBe("2026-03-01");
    expect(minIsoDate("2026-01-01", "2026-03-01")).toBe("2026-01-01");
    expect(minIsoDate("2026-03-01", "2026-01-01")).toBe("2026-01-01");
    expect(minIsoDate("2026-03-01", "2026-03-01")).toBe("2026-03-01");
  });
});

describe("isWithin", () => {
  it("is inclusive on both ends", () => {
    expect(isWithin("2026-03-01", "2026-03-01", "2026-03-07")).toBe(true);
    expect(isWithin("2026-03-07", "2026-03-01", "2026-03-07")).toBe(true);
    expect(isWithin("2026-03-04", "2026-03-01", "2026-03-07")).toBe(true);
    expect(isWithin("2026-02-28", "2026-03-01", "2026-03-07")).toBe(false);
    expect(isWithin("2026-03-08", "2026-03-01", "2026-03-07")).toBe(false);
  });

  it("is always false for an empty range (from > to)", () => {
    expect(isWithin("2026-03-01", "2026-03-01", "2026-02-28")).toBe(false);
    expect(isWithin("2026-02-28", "2026-03-01", "2026-02-28")).toBe(false);
  });
});
