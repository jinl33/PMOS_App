import { describe, expect, it } from "vitest";
import { resolveHanYakDoses } from "@/lib/domain/hanYak";
import { HAN_YAK_MAX_DOSES } from "@/lib/domain/types";

type Stored = number | null | undefined;
type Scope = Parameters<typeof resolveHanYakDoses>[2];

const STORED: readonly Stored[] = [null, undefined, 0, 1, 2, 3];
/** Column order of every TABLE row. */
const COUNTS = [null, 0, 1, 2, 3, 5] as const;

/**
 * Hand-written expected results (not computed from the resolver's formula).
 * Rows follow STORED, columns follow COUNTS. Each cell is the value ("N" = null)
 * followed by "+" when `changed` is true or "=" when it is false.
 */
const TABLE: Record<"day_total" | "additional" | "null", ReadonlyArray<readonly string[]>> = {
  additional: [
    // count: null   0     1     2     3     5
    ["N=", "0+", "1+", "2+", "3+", "3+"], // stored null
    ["N=", "0+", "1+", "2+", "3+", "3+"], // stored undefined
    ["0=", "0=", "1+", "2+", "3+", "3+"], // stored 0
    ["1=", "1=", "2+", "3+", "3+", "3+"], // stored 1
    ["2=", "2=", "3+", "3+", "3+", "3+"], // stored 2
    ["3=", "3=", "3=", "3=", "3=", "3="], // stored 3
  ],
  day_total: [
    // count: null   0     1     2     3     5
    ["N=", "0+", "1+", "2+", "3+", "3+"], // stored null
    ["N=", "0+", "1+", "2+", "3+", "3+"], // stored undefined
    ["0=", "0=", "1+", "2+", "3+", "3+"], // stored 0
    ["1=", "0+", "1=", "2+", "3+", "3+"], // stored 1
    ["2=", "0+", "1+", "2=", "3+", "3+"], // stored 2
    ["3=", "0+", "1+", "2+", "3=", "3="], // stored 3
  ],
  null: [
    // count: null   0     1     2     3     5
    ["N=", "N=", "N=", "N=", "N=", "N="], // stored null
    ["N=", "N=", "N=", "N=", "N=", "N="], // stored undefined
    ["0=", "0=", "0=", "0=", "0=", "0="], // stored 0
    ["1=", "1=", "1=", "1=", "1=", "1="], // stored 1
    ["2=", "2=", "2=", "2=", "2=", "2="], // stored 2
    ["3=", "3=", "3=", "3=", "3=", "3="], // stored 3
  ],
};

/** Decodes a TABLE cell (notation only; no resolver logic). */
function cell(code: string): { value: number | null; changed: boolean } {
  return { value: code[0] === "N" ? null : Number(code[0]), changed: code[1] === "+" };
}

const TABLE_CASES = (["day_total", "additional", "null"] as const).flatMap((scopeKey) =>
  STORED.flatMap((stored, row) =>
    COUNTS.map((count, col) => ({ scopeKey, stored, count, expected: TABLE[scopeKey][row][col] })),
  ),
);

describe("resolveHanYakDoses: SPEC §5.1 examples", () => {
  it("stored 1 + additional 1 → 2", () => {
    expect(resolveHanYakDoses(1, 1, "additional")).toEqual({ value: 2, changed: true });
  });

  it("stored 1 + day_total 2 → 2 (never 3)", () => {
    expect(resolveHanYakDoses(1, 2, "day_total")).toEqual({ value: 2, changed: true });
  });

  it("stored 3 + additional 1 → 3, unchanged", () => {
    expect(resolveHanYakDoses(3, 1, "additional")).toEqual({ value: 3, changed: false });
  });

  it("no stored value + 'took 1 pouch' (additional) → 1; '오늘 한약 못 먹음' (day_total 0) → 0", () => {
    expect(resolveHanYakDoses(null, 1, "additional")).toEqual({ value: 1, changed: true });
    expect(resolveHanYakDoses(2, 0, "day_total")).toEqual({ value: 0, changed: true });
  });
});

describe("resolveHanYakDoses: full stored × scope × count table", () => {
  it("has 6 stored × 3 scope × 6 count hand-written cells", () => {
    expect(TABLE_CASES).toHaveLength(6 * 3 * 6);
  });

  it.each(TABLE_CASES)(
    "scope $scopeKey, stored $stored, count $count → $expected",
    ({ scopeKey, stored, count, expected }) => {
      const scope = scopeKey === "null" ? null : scopeKey;
      const result = resolveHanYakDoses(stored, count, scope);
      expect(result).toEqual(cell(expected));
      // undefined behaves exactly like null, for count and for scope.
      if (count === null) expect(resolveHanYakDoses(stored, undefined, scope)).toEqual(cell(expected));
      if (scope === null) expect(resolveHanYakDoses(stored, count, undefined)).toEqual(cell(expected));
      // Every resolved value is null or an integer in 0..HAN_YAK_MAX_DOSES.
      if (result.value !== null) {
        expect(Number.isInteger(result.value)).toBe(true);
        expect(result.value).toBeGreaterThanOrEqual(0);
        expect(result.value).toBeLessThanOrEqual(HAN_YAK_MAX_DOSES);
      }
    },
  );
});

describe("resolveHanYakDoses: no-op cases", () => {
  it("both null/undefined keeps stored (undefined stored becomes null)", () => {
    expect(resolveHanYakDoses(2, null, null)).toEqual({ value: 2, changed: false });
    expect(resolveHanYakDoses(undefined, undefined, undefined)).toEqual({ value: null, changed: false });
    expect(resolveHanYakDoses(null, null, null)).toEqual({ value: null, changed: false });
  });

  it("a mismatched pair (count without scope, scope without count) keeps stored", () => {
    expect(resolveHanYakDoses(1, 2, null)).toEqual({ value: 1, changed: false });
    expect(resolveHanYakDoses(1, null, "day_total")).toEqual({ value: 1, changed: false });
    expect(resolveHanYakDoses(null, 2, undefined)).toEqual({ value: null, changed: false });
    expect(resolveHanYakDoses(null, undefined, "additional")).toEqual({ value: null, changed: false });
  });

  it.each([-1, 1.5, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "an invalid count %s is a no-op for every scope",
    (count) => {
      for (const scope of ["day_total", "additional", null] as const) {
        expect(resolveHanYakDoses(1, count, scope)).toEqual({ value: 1, changed: false });
        expect(resolveHanYakDoses(null, count, scope)).toEqual({ value: null, changed: false });
      }
    },
  );

  it("a non-number count (bad cast) is a no-op", () => {
    expect(resolveHanYakDoses(1, "2" as unknown as number, "day_total")).toEqual({ value: 1, changed: false });
  });

  it("an unknown scope is a no-op", () => {
    for (const scope of ["total", "", "DAY_TOTAL"]) {
      expect(resolveHanYakDoses(1, 2, scope as Scope)).toEqual({ value: 1, changed: false });
      expect(resolveHanYakDoses(undefined, 2, scope as Scope)).toEqual({ value: null, changed: false });
    }
  });
});

describe("resolveHanYakDoses: clamping and `changed`", () => {
  it("day_total clamps large counts to HAN_YAK_MAX_DOSES", () => {
    expect(resolveHanYakDoses(null, 100, "day_total")).toEqual({ value: HAN_YAK_MAX_DOSES, changed: true });
    expect(resolveHanYakDoses(3, 7, "day_total")).toEqual({ value: 3, changed: false });
  });

  it("additional caps at HAN_YAK_MAX_DOSES", () => {
    expect(resolveHanYakDoses(2, 100, "additional")).toEqual({ value: HAN_YAK_MAX_DOSES, changed: true });
    expect(resolveHanYakDoses(2, Number.MAX_SAFE_INTEGER, "additional")).toEqual({ value: 3, changed: true });
  });

  it("day_total can lower a stored value (the note states the whole day)", () => {
    expect(resolveHanYakDoses(3, 1, "day_total")).toEqual({ value: 1, changed: true });
  });

  it("writing the same value reports changed: false; null → 0 reports changed: true", () => {
    expect(resolveHanYakDoses(2, 2, "day_total")).toEqual({ value: 2, changed: false });
    expect(resolveHanYakDoses(2, 0, "additional")).toEqual({ value: 2, changed: false });
    expect(resolveHanYakDoses(null, 0, "additional")).toEqual({ value: 0, changed: true });
    expect(resolveHanYakDoses(undefined, 0, "day_total")).toEqual({ value: 0, changed: true });
  });

  it("a -0 count behaves as 0 and never yields -0", () => {
    const a = resolveHanYakDoses(null, -0, "day_total");
    const b = resolveHanYakDoses(null, -0, "additional");
    expect(Object.is(a.value, 0)).toBe(true);
    expect(Object.is(b.value, 0)).toBe(true);
  });
});

describe("resolveHanYakDoses: invalid stored value", () => {
  it.each([4, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("throws RangeError for stored %s", (stored) => {
    expect(() => resolveHanYakDoses(stored, 1, "additional")).toThrow(RangeError);
    expect(() => resolveHanYakDoses(stored, null, null)).toThrow(RangeError);
  });
});
