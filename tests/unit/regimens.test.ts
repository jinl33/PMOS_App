import { describe, expect, it } from "vitest";
import { mulberry32 } from "@/db/scenarios";
import { addDays } from "@/lib/domain/dates";
import {
  compareRegimenSummary,
  compareText,
  isRegimenActiveOn,
  pickHeaderRegimenLabel,
  toRegimenSummary,
} from "@/lib/domain/regimens";
import { RegimenSchema, RegimenSummarySchema, type Regimen, type RegimenSummary } from "@/lib/domain/types";

const TODAY = "2026-12-01";
const YESTERDAY = addDays(TODAY, -1);
const TOMORROW = addDays(TODAY, 1);
const ago = (n: number) => addDays(TODAY, -n);

let nextId = 1;
function regimen(overrides: Partial<Regimen>): Regimen {
  const id = `00000000-0000-4000-8000-${String(nextId++).padStart(12, "0")}`;
  return RegimenSchema.parse({
    id,
    type: "han_yak",
    label: "한약",
    clinicName: null,
    focusTags: [],
    startedAt: ago(10),
    endedAt: null,
    isBaselinePillStop: false,
    notes: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  });
}

function summary(overrides: Partial<RegimenSummary>): RegimenSummary {
  return {
    type: "han_yak",
    label: "A",
    focusTags: [],
    startedAt: "2026-01-01",
    endedAt: null,
    isBaselinePillStop: false,
    ...overrides,
  };
}

function shuffled<T>(items: readonly T[], seed: number): T[] {
  const rng = mulberry32(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

describe("compareText", () => {
  it("uses code-point order, not locale order", () => {
    expect(compareText("a", "b")).toBe(-1);
    expect(compareText("b", "a")).toBe(1);
    expect(compareText("a", "a")).toBe(0);
    // Uppercase sorts before lowercase; Hangul after Latin.
    expect(compareText("Zinc", "apple")).toBe(-1);
    expect(compareText("한약", "Zinc")).toBe(1);
    expect(["b", "한약", "B", "a", "A"].sort(compareText)).toEqual(["A", "B", "a", "b", "한약"]);
  });
});

describe("isRegimenActiveOn", () => {
  it.each([
    ["starts today", { startedAt: TODAY, endedAt: null }, true],
    ["ends today", { startedAt: ago(30), endedAt: TODAY }, true],
    ["starts and ends today", { startedAt: TODAY, endedAt: TODAY }, true],
    ["open-ended, started earlier", { startedAt: ago(30), endedAt: null }, true],
    ["ends in the future", { startedAt: ago(30), endedAt: TOMORROW }, true],
    ["ended yesterday", { startedAt: ago(30), endedAt: YESTERDAY }, false],
    ["starts tomorrow", { startedAt: TOMORROW, endedAt: null }, false],
  ] as const)("%s → %s", (_name, r, active) => {
    expect(isRegimenActiveOn(r, TODAY)).toBe(active);
  });
});

describe("toRegimenSummary", () => {
  it("keeps only the LLM-safe fields and copies focusTags", () => {
    const r = regimen({
      type: "western_med",
      label: "Oral Contraceptive (Stopped)",
      clinicName: "가상테스트한의원",
      focusTags: ["cycle"],
      startedAt: ago(400),
      endedAt: ago(60),
      isBaselinePillStop: true,
      notes: "private note",
    });
    const s = toRegimenSummary(r);
    expect(s).toEqual({
      type: "western_med",
      label: "Oral Contraceptive (Stopped)",
      focusTags: ["cycle"],
      startedAt: ago(400),
      endedAt: ago(60),
      isBaselinePillStop: true,
    });
    expect(Object.keys(s).sort()).toEqual(["endedAt", "focusTags", "isBaselinePillStop", "label", "startedAt", "type"]);
    expect(s.focusTags).not.toBe(r.focusTags);
    expect(RegimenSummarySchema.strict().parse(s)).toEqual(s);
  });
});

describe("compareRegimenSummary", () => {
  const base = summary({});

  it("orders by startedAt, then label, then type", () => {
    expect(compareRegimenSummary(summary({ startedAt: "2026-01-01" }), summary({ startedAt: "2026-01-02" }))).toBeLessThan(0);
    expect(compareRegimenSummary(summary({ startedAt: "2026-01-02", label: "A" }), summary({ startedAt: "2026-01-01", label: "Z" }))).toBeGreaterThan(0);
    expect(compareRegimenSummary(summary({ label: "B" }), summary({ label: "a" }))).toBeLessThan(0);
    expect(compareRegimenSummary(summary({ type: "supplement" }), summary({ type: "acupuncture" }))).toBeGreaterThan(0);
  });

  it("then endedAt ascending with null (ongoing) last", () => {
    expect(compareRegimenSummary(summary({ endedAt: "2026-02-01" }), summary({ endedAt: "2026-03-01" }))).toBeLessThan(0);
    expect(compareRegimenSummary(summary({ endedAt: "2026-03-01" }), summary({ endedAt: "2026-02-01" }))).toBeGreaterThan(0);
    expect(compareRegimenSummary(summary({ endedAt: null }), summary({ endedAt: "2026-03-01" }))).toBeGreaterThan(0);
    expect(compareRegimenSummary(summary({ endedAt: "2026-03-01" }), summary({ endedAt: null }))).toBeLessThan(0);
  });

  it("then isBaselinePillStop (false first), then focusTags element-wise", () => {
    expect(compareRegimenSummary(summary({ isBaselinePillStop: true }), base)).toBeGreaterThan(0);
    expect(compareRegimenSummary(base, summary({ isBaselinePillStop: true }))).toBeLessThan(0);
    expect(compareRegimenSummary(summary({ focusTags: ["a", "b"] }), summary({ focusTags: ["a", "c"] }))).toBeLessThan(0);
    expect(compareRegimenSummary(summary({ focusTags: ["b"] }), summary({ focusTags: ["a", "z"] }))).toBeGreaterThan(0);
    expect(compareRegimenSummary(summary({ focusTags: ["a"] }), summary({ focusTags: ["a", "b"] }))).toBeLessThan(0);
    expect(compareRegimenSummary(summary({ focusTags: ["a", "b"] }), summary({ focusTags: ["a"] }))).toBeGreaterThan(0);
  });

  it("is 0 only for field-wise equal summaries", () => {
    expect(compareRegimenSummary(base, summary({}))).toBe(0);
    expect(
      compareRegimenSummary(
        summary({ endedAt: "2026-02-01", focusTags: ["warmth"] }),
        summary({ endedAt: "2026-02-01", focusTags: ["warmth"] }),
      ),
    ).toBe(0);
  });
});

describe("pickHeaderRegimenLabel", () => {
  it("returns null with no regimens or none active on the date", () => {
    expect(pickHeaderRegimenLabel([], TODAY)).toBeNull();
    expect(
      pickHeaderRegimenLabel(
        [
          regimen({ label: "ended yesterday", startedAt: ago(30), endedAt: YESTERDAY }),
          regimen({ label: "starts tomorrow", startedAt: TOMORROW, type: "supplement" }),
        ],
        TODAY,
      ),
    ).toBeNull();
  });

  it("treats a regimen starting today or ending today as active", () => {
    expect(pickHeaderRegimenLabel([regimen({ label: "starts today", startedAt: TODAY })], TODAY)).toBe("starts today");
    expect(pickHeaderRegimenLabel([regimen({ label: "ends today", startedAt: ago(20), endedAt: TODAY })], TODAY)).toBe(
      "ends today",
    );
    expect(
      pickHeaderRegimenLabel(
        [
          regimen({ label: "ended yesterday", startedAt: ago(5), endedAt: YESTERDAY }),
          regimen({ label: "starts tomorrow", startedAt: TOMORROW }),
          regimen({ label: "older active", startedAt: ago(40) }),
        ],
        TODAY,
      ),
    ).toBe("older active");
  });

  it("prefers an active han_yak regimen over a more recently started regimen of another type", () => {
    const regimens = [
      regimen({ label: "한약 Batch #2", type: "han_yak", startedAt: ago(25) }),
      regimen({ label: "Inositol", type: "supplement", startedAt: ago(2) }),
      regimen({ label: "Acupuncture", type: "acupuncture", startedAt: TODAY }),
    ];
    expect(pickHeaderRegimenLabel(regimens, TODAY)).toBe("한약 Batch #2");
  });

  it("picks the most recently started active han_yak regimen", () => {
    const regimens = [
      regimen({ label: "한약 Batch #1", startedAt: ago(55) }),
      regimen({ label: "한약 Batch #2", startedAt: ago(25) }),
      regimen({ label: "한약 Batch #3 (future)", startedAt: TOMORROW }),
    ];
    expect(pickHeaderRegimenLabel(regimens, TODAY)).toBe("한약 Batch #2");
  });

  it("falls back to the most recently started active regimen of any type", () => {
    const regimens = [
      regimen({ label: "한약 Batch #1", startedAt: ago(55), endedAt: YESTERDAY }),
      regimen({ label: "Inositol", type: "supplement", startedAt: ago(50) }),
      regimen({ label: "Acupuncture", type: "acupuncture", startedAt: ago(3) }),
      regimen({ label: "Pill", type: "western_med", startedAt: ago(400), endedAt: ago(60), isBaselinePillStop: true }),
    ];
    expect(pickHeaderRegimenLabel(regimens, TODAY)).toBe("Acupuncture");
  });

  it("breaks a startedAt tie by createdAt desc, then label asc, then id asc", () => {
    const early = "2026-11-01T00:00:00.000Z";
    const late = "2026-11-02T00:00:00.000Z";
    expect(
      pickHeaderRegimenLabel(
        [regimen({ label: "A", createdAt: early }), regimen({ label: "Z", createdAt: late })],
        TODAY,
      ),
    ).toBe("Z");
    expect(
      pickHeaderRegimenLabel(
        [regimen({ label: "b", createdAt: late }), regimen({ label: "B", createdAt: late })],
        TODAY,
      ),
    ).toBe("B");
    const first = regimen({ id: "00000000-0000-4000-8000-0000000000aa", label: "same", notes: "first" });
    const second = regimen({ id: "00000000-0000-4000-8000-0000000000bb", label: "same", notes: "second" });
    expect(pickHeaderRegimenLabel([second, first], TODAY)).toBe("same");
  });

  it("does not depend on input order", () => {
    const regimens = [
      regimen({ label: "한약 Batch #1", startedAt: ago(55), endedAt: ago(26) }),
      regimen({ label: "한약 Batch #2", startedAt: ago(25), createdAt: "2026-11-05T00:00:00.000Z" }),
      regimen({ label: "한약 Batch #2b", startedAt: ago(25), createdAt: "2026-11-06T00:00:00.000Z" }),
      regimen({ label: "한약 Batch #2a", startedAt: ago(25), createdAt: "2026-11-06T00:00:00.000Z" }),
      regimen({ label: "Inositol", type: "supplement", startedAt: ago(1) }),
    ];
    for (let seed = 1; seed <= 20; seed++) {
      expect(pickHeaderRegimenLabel(shuffled(regimens, seed), TODAY)).toBe("한약 Batch #2a");
    }
  });

  it("does not mutate its input", () => {
    const regimens = Object.freeze([
      Object.freeze(regimen({ label: "B", startedAt: ago(3) })),
      Object.freeze(regimen({ label: "A", startedAt: ago(1) })),
    ]);
    expect(pickHeaderRegimenLabel(regimens, TODAY)).toBe("A");
  });

  it("rejects an invalid date", () => {
    expect(() => pickHeaderRegimenLabel([], "2026-02-30")).toThrow(RangeError);
  });
});
