import { describe, expect, it } from "vitest";
import { mergeParsedNote, type StoredLogFields } from "@/lib/domain/noteMerge";
import { SUPPLEMENTS_MAX_PER_DAY, type ParsedNote } from "@/lib/domain/types";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** A ParsedNote with every field "unmentioned", overridden by `over`. */
const parsed = (over: Partial<ParsedNote> = {}): ParsedNote => ({
  han_yak_count: null,
  han_yak_scope: null,
  cycle_signal: null,
  energy_level: null,
  body_signals: {},
  supplements_taken: [],
  confidence_note: null,
  ...over,
});

const STORED: StoredLogFields = deepFreeze({
  hanYakDoses: 1,
  cycleSignal: "cramps",
  energyLevel: 2,
  bodySignals: { cold_hands_feet: true, digestion: "ok", mood: "calm, a bit tired" },
  supplementsTaken: ["Inositol", "Vitamin D"],
} satisfies StoredLogFields);

describe("mergeParsedNote — rule table", () => {
  it.each<[string, StoredLogFields | null, ParsedNote, Partial<ReturnType<typeof mergeParsedNote>>]>([
    ["nothing parsed keeps everything", STORED, parsed(), { hanYakDoses: 1, cycleSignal: "cramps", energyLevel: 2, appliedFields: [] }],
    ["han_yak additional adds to stored", STORED, parsed({ han_yak_count: 1, han_yak_scope: "additional" }), { hanYakDoses: 2, appliedFields: ["hanYakDoses"] }],
    ["han_yak day_total replaces stored", STORED, parsed({ han_yak_count: 2, han_yak_scope: "day_total" }), { hanYakDoses: 2, appliedFields: ["hanYakDoses"] }],
    ["han_yak day_total equal to stored is not applied", STORED, parsed({ han_yak_count: 1, han_yak_scope: "day_total" }), { hanYakDoses: 1, appliedFields: [] }],
    ["han_yak mismatched pair is a no-op", STORED, parsed({ han_yak_count: 2, han_yak_scope: null }), { hanYakDoses: 1, appliedFields: [] }],
    ["han_yak scope without count is a no-op", STORED, parsed({ han_yak_count: null, han_yak_scope: "additional" }), { hanYakDoses: 1, appliedFields: [] }],
    ["cycle_signal non-null overwrites", STORED, parsed({ cycle_signal: "spotting" }), { cycleSignal: "spotting", appliedFields: ["cycleSignal"] }],
    ["explicit cycle_signal 'none' overwrites", STORED, parsed({ cycle_signal: "none" }), { cycleSignal: "none", appliedFields: ["cycleSignal"] }],
    ["cycle_signal equal to stored is not applied", STORED, parsed({ cycle_signal: "cramps" }), { cycleSignal: "cramps", appliedFields: [] }],
    ["cycle_signal absent keeps stored", STORED, parsed({ cycle_signal: undefined }), { cycleSignal: "cramps", appliedFields: [] }],
    ["energy_level non-null overwrites", STORED, parsed({ energy_level: 3 }), { energyLevel: 3, appliedFields: ["energyLevel"] }],
    ["energy_level equal to stored is not applied", STORED, parsed({ energy_level: 2 }), { energyLevel: 2, appliedFields: [] }],
    ["energy_level null keeps stored", STORED, parsed({ energy_level: null }), { energyLevel: 2, appliedFields: [] }],
  ])("%s", (_label, stored, note, expected) => {
    expect(mergeParsedNote(stored, note)).toMatchObject(expected);
  });
});

describe("mergeParsedNote — SPEC §5.1 Option A examples", () => {
  const withDoses = (hanYakDoses: number | null): StoredLogFields => ({ ...STORED, hanYakDoses });

  it('stored 1 + "저녁 한약도 먹음" (count 1, additional) → 2', () => {
    const out = mergeParsedNote(withDoses(1), parsed({ han_yak_count: 1, han_yak_scope: "additional" }));
    expect(out.hanYakDoses).toBe(2);
    expect(out.appliedFields).toEqual(["hanYakDoses"]);
  });

  it('stored 1 + "오늘 한약 두 번 다 먹음" (count 2, day_total) → 2, never 3', () => {
    expect(mergeParsedNote(withDoses(1), parsed({ han_yak_count: 2, han_yak_scope: "day_total" })).hanYakDoses).toBe(2);
  });

  it('stored 3 + "took another pouch" (count 1, additional) → 3, capped and not applied', () => {
    const out = mergeParsedNote(withDoses(3), parsed({ han_yak_count: 1, han_yak_scope: "additional" }));
    expect(out.hanYakDoses).toBe(3);
    expect(out.appliedFields).toEqual([]);
  });

  it("stored null + additional counts from 0", () => {
    expect(mergeParsedNote(withDoses(null), parsed({ han_yak_count: 1, han_yak_scope: "additional" })).hanYakDoses).toBe(1);
  });

  it("an out-of-range stored value is a programming error", () => {
    expect(() => mergeParsedNote(withDoses(5), parsed())).toThrow(RangeError);
  });
});

describe("mergeParsedNote — no stored row", () => {
  it("defaults to cycleSignal 'none', null doses/energy, empty signals and supplements", () => {
    expect(mergeParsedNote(null, parsed())).toEqual({
      hanYakDoses: null,
      cycleSignal: "none",
      energyLevel: null,
      bodySignals: {},
      supplementsTaken: [],
      appliedFields: [],
    });
  });

  it("applies every parsed field onto an empty day", () => {
    const out = mergeParsedNote(
      null,
      parsed({
        han_yak_count: 1,
        han_yak_scope: "day_total",
        cycle_signal: "spotting",
        energy_level: 1,
        body_signals: { pelvic_twinge: true, sleep: "poor", digestion: null },
        supplements_taken: ["Inositol"],
      }),
    );
    expect(out).toEqual({
      hanYakDoses: 1,
      cycleSignal: "spotting",
      energyLevel: 1,
      bodySignals: { sleep: "poor", pelvic_twinge: true },
      supplementsTaken: ["Inositol"],
      appliedFields: ["hanYakDoses", "cycleSignal", "energyLevel", "supplementsTaken", "bodySignals.sleep", "bodySignals.pelvic_twinge"],
    });
  });

  it("a parsed 'none' on an empty day is not a change", () => {
    expect(mergeParsedNote(null, parsed({ cycle_signal: "none" })).appliedFields).toEqual([]);
  });
});

describe("mergeParsedNote — body signals", () => {
  it("overwrites per key, keeps unmentioned keys and always keeps mood", () => {
    const out = mergeParsedNote(
      STORED,
      parsed({
        body_signals: {
          cold_hands_feet: false,
          lower_abdomen_cold: true,
          digestion: null,
          sleep: undefined,
          bloating: true,
          pelvic_twinge: null,
          acne_flare: true,
        },
      }),
    );
    expect(out.bodySignals).toEqual({
      cold_hands_feet: false,
      lower_abdomen_cold: true,
      digestion: "ok",
      bloating: true,
      acne_flare: true,
      mood: "calm, a bit tired",
    });
    expect(out.appliedFields).toEqual([
      "bodySignals.cold_hands_feet",
      "bodySignals.lower_abdomen_cold",
      "bodySignals.bloating",
      "bodySignals.acne_flare",
    ]);
  });

  it("a parsed value equal to the stored one is kept but not reported", () => {
    const out = mergeParsedNote(STORED, parsed({ body_signals: { cold_hands_feet: true, digestion: "good" } }));
    expect(out.bodySignals).toEqual({ cold_hands_feet: true, digestion: "good", mood: "calm, a bit tired" });
    expect(out.appliedFields).toEqual(["bodySignals.digestion"]);
  });

  it("returns keys in BodySignalsSchema order with mood last, and never mutates inputs", () => {
    const stored = deepFreeze({ ...STORED, bodySignals: { mood: "ok", sleep: "good", cold_hands_feet: true } } as StoredLogFields);
    const note = deepFreeze(parsed({ body_signals: { acne_flare: true, bloating: false } }));
    const out = mergeParsedNote(stored, note);
    expect(Object.keys(out.bodySignals)).toEqual(["cold_hands_feet", "sleep", "bloating", "acne_flare", "mood"]);
    expect(out.bodySignals).not.toBe(stored.bodySignals);
    expect(out.supplementsTaken).not.toBe(stored.supplementsTaken);
  });
});

describe("mergeParsedNote — supplements", () => {
  it("unions case-insensitively: stored spelling and order first, then new tags in parsed order", () => {
    const out = mergeParsedNote(
      STORED,
      parsed({ supplements_taken: ["magnesium", "INOSITOL", " vitamin d ", "Omega-3", "Magnesium"] }),
    );
    expect(out.supplementsTaken).toEqual(["Inositol", "Vitamin D", "magnesium", "Omega-3"]);
    expect(out.appliedFields).toEqual(["supplementsTaken"]);
  });

  it("only already-stored tags → unchanged and not applied", () => {
    const out = mergeParsedNote(STORED, parsed({ supplements_taken: ["vitamin D", "inositol"] }));
    expect(out.supplementsTaken).toEqual(["Inositol", "Vitamin D"]);
    expect(out.appliedFields).toEqual([]);
  });

  it("drops blank tags and reports a stored list that dedupe/trim changed", () => {
    const stored: StoredLogFields = { ...STORED, supplementsTaken: [" Inositol", "inositol ", "   "] };
    const out = mergeParsedNote(stored, parsed());
    expect(out.supplementsTaken).toEqual(["Inositol"]);
    expect(out.appliedFields).toEqual(["supplementsTaken"]);
  });

  it(`caps the union at ${SUPPLEMENTS_MAX_PER_DAY} tags, keeping stored tags first`, () => {
    const storedTags = Array.from({ length: SUPPLEMENTS_MAX_PER_DAY - 1 }, (_, i) => `Stored ${i}`);
    const out = mergeParsedNote({ ...STORED, supplementsTaken: storedTags }, parsed({ supplements_taken: ["New A", "New B"] }));
    expect(out.supplementsTaken).toHaveLength(SUPPLEMENTS_MAX_PER_DAY);
    expect(out.supplementsTaken.at(-1)).toBe("New A");
    expect(out.supplementsTaken).not.toContain("New B");
  });
});

describe("mergeParsedNote — appliedFields order", () => {
  it("lists exactly the changed paths in contract order", () => {
    const out = mergeParsedNote(
      STORED,
      parsed({
        body_signals: { acne_flare: true, cold_hands_feet: false },
        supplements_taken: ["Iron"],
        energy_level: 1,
        cycle_signal: "spotting",
        han_yak_count: 0,
        han_yak_scope: "day_total",
      }),
    );
    expect(out.appliedFields).toEqual([
      "hanYakDoses",
      "cycleSignal",
      "energyLevel",
      "supplementsTaken",
      "bodySignals.cold_hands_feet",
      "bodySignals.acne_flare",
    ]);
    expect(out.hanYakDoses).toBe(0);
  });
});
