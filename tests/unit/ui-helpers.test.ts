import { describe, expect, it } from "vitest";
import { bodyChipOn, bodyChipPatch } from "@/components/bodyChips";
import { localIsoDate } from "@/components/localDate";
import { parseTags, sortRegimens } from "@/components/settings/regimenHelpers";
import { regimenRows } from "@/components/timeline/regimenRows";
import { headerTitle, relativeDayLabel } from "@/components/today/headerTitle";
import { applyPatch, emptyLog } from "@/components/today/logPatch";
import { buildParsedChips, chipPatch, type ParsedChip } from "@/components/today/parsedChips";
import { addDays } from "@/lib/domain/dates";
import type { BodySignals, DailyLog, IsoDate, Regimen } from "@/lib/domain/types";
import { strings } from "@/lib/i18n/strings";

const TODAY: IsoDate = "2026-12-22";
const LOCALES = ["ko", "en"] as const;

function log(overrides: Partial<DailyLog> = {}, body: BodySignals = {}): DailyLog {
  return { ...emptyLog(TODAY), ...overrides, bodySignals: { ...body } };
}

let regimenSeq = 0;
function regimen(overrides: Partial<Regimen>): Regimen {
  regimenSeq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(regimenSeq).padStart(12, "0")}`,
    type: "han_yak",
    label: `Regimen ${regimenSeq}`,
    clinicName: null,
    focusTags: [],
    startedAt: "2026-10-01",
    endedAt: null,
    isBaselinePillStop: false,
    notes: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* headerTitle (AGENTS.md M4 Home header rule)                         */
/* ------------------------------------------------------------------ */

describe("headerTitle", () => {
  const pillActive = { daysWithoutNaturalBleed: null, countSuppressedReason: "active_pill_regimen" } as const;
  const noData = { daysWithoutNaturalBleed: null, countSuppressedReason: null } as const;
  const day60 = { daysWithoutNaturalBleed: 60, countSuppressedReason: null } as const;

  it.each(LOCALES)("active pill regimen shows the label only (%s)", (locale) => {
    expect(headerTitle(strings[locale], pillActive, "피임약 (복용 중)")).toBe("피임약 (복용 중)");
  });

  it.each(LOCALES)("suppressed count wins even if a number slipped through (%s)", (locale) => {
    const state = { daysWithoutNaturalBleed: 12, countSuppressedReason: "active_pill_regimen" } as const;
    expect(headerTitle(strings[locale], state, "Pill")).toBe("Pill");
  });

  it.each(LOCALES)("null count without a label gives the neutral title (%s)", (locale) => {
    const t = strings[locale];
    expect(headerTitle(t, noData, null)).toBe(t.today.neutralTitle);
    expect(headerTitle(t, noData, "   ")).toBe(t.today.neutralTitle);
    expect(headerTitle(t, pillActive, null)).toBe(t.today.neutralTitle);
  });

  it.each(LOCALES)("known count: 'Day N' alone and 'Day N · label' (%s)", (locale) => {
    const t = strings[locale];
    expect(headerTitle(t, day60, null)).toBe("Day 60");
    expect(headerTitle(t, day60, "  ")).toBe("Day 60");
    expect(headerTitle(t, day60, " 한약 Batch #1 ")).toBe("Day 60 · 한약 Batch #1");
    expect(headerTitle(t, { daysWithoutNaturalBleed: 0, countSuppressedReason: null }, null)).toBe("Day 0");
  });

  it.each(LOCALES)("a null count never renders 'Day', '·' or a dash (%s)", (locale) => {
    const t = strings[locale];
    for (const state of [pillActive, noData]) {
      for (const label of [null, "", "피임약 (복용 중)", "Yaz", "한약 2차"]) {
        const title = headerTitle(t, state, label);
        expect(title).not.toMatch(/\bDay\b/);
        expect(title).not.toContain("·");
        expect(title).not.toMatch(/[–—]/);
        // A hyphen inside a word ("check-in") is spelling, not a separator.
        expect(title).not.toMatch(/(^|[^\p{L}])-|-($|[^\p{L}])/u);
        expect(title.trim()).toBe(title);
        expect(title.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("relativeDayLabel", () => {
  it("names today and yesterday, else a short date", () => {
    expect(relativeDayLabel(strings.ko, "ko", TODAY, TODAY)).toBe("오늘");
    expect(relativeDayLabel(strings.en, "en", addDays(TODAY, -1), TODAY)).toBe("Yesterday");
    expect(relativeDayLabel(strings.en, "en", "2026-12-01", TODAY)).toBe("Dec 1");
    expect(relativeDayLabel(strings.ko, "ko", "2026-12-01", TODAY)).toBe("12월 1일");
  });
});

/* ------------------------------------------------------------------ */
/* Body Feel chips (SPEC decision log "M4 Today chip mapping")          */
/* ------------------------------------------------------------------ */

describe("bodyChipPatch / bodyChipOn", () => {
  it("warm / good digestion sets digestion good and clears bloating; off clears digestion", () => {
    expect(bodyChipPatch(log(), "warmGood", true)).toEqual({ digestion: "good" });
    expect(bodyChipPatch(log({}, { bloating: true, digestion: "poor" }), "warmGood", true)).toEqual({
      digestion: "good",
      bloating: null,
    });
    expect(bodyChipPatch(log({}, { digestion: "good" }), "warmGood", false)).toEqual({ digestion: null });
  });

  it("bloated sets bloating + poor digestion; off clears both only when digestion is poor", () => {
    expect(bodyChipPatch(log(), "bloated", true)).toEqual({ bloating: true, digestion: "poor" });
    expect(bodyChipPatch(log({}, { bloating: true, digestion: "poor" }), "bloated", false)).toEqual({
      bloating: null,
      digestion: null,
    });
    expect(bodyChipPatch(log({}, { bloating: true, digestion: "good" }), "bloated", false)).toEqual({ bloating: null });
  });

  it("cold hands, cold belly and poor sleep set or clear (never the opposite value)", () => {
    expect(bodyChipPatch(log(), "coldHands", true)).toEqual({ cold_hands_feet: true });
    expect(bodyChipPatch(log(), "coldHands", false)).toEqual({ cold_hands_feet: null });
    expect(bodyChipPatch(log(), "coldBelly", true)).toEqual({ lower_abdomen_cold: true });
    expect(bodyChipPatch(log(), "coldBelly", false)).toEqual({ lower_abdomen_cold: null });
    expect(bodyChipPatch(log(), "poorSleep", true)).toEqual({ sleep: "poor" });
    expect(bodyChipPatch(log(), "poorSleep", false)).toEqual({ sleep: null });
  });

  it("the two digestion chips are mutually exclusive after a patch", () => {
    let current = log({}, { bloating: true, digestion: "poor" });
    current = applyPatch(current, { bodySignals: bodyChipPatch(current, "warmGood", true) });
    expect(bodyChipOn(current, "warmGood")).toBe(true);
    expect(bodyChipOn(current, "bloated")).toBe(false);
    current = applyPatch(current, { bodySignals: bodyChipPatch(current, "bloated", true) });
    expect(bodyChipOn(current, "bloated")).toBe(true);
    expect(bodyChipOn(current, "warmGood")).toBe(false);
  });

  it("reads chip state from body_signals", () => {
    const b = log({}, { cold_hands_feet: true, lower_abdomen_cold: false, sleep: "poor", bloating: true });
    expect(bodyChipOn(b, "coldHands")).toBe(true);
    expect(bodyChipOn(b, "coldBelly")).toBe(false);
    expect(bodyChipOn(b, "poorSleep")).toBe(true);
    expect(bodyChipOn(b, "bloated")).toBe(true);
    expect(bodyChipOn(log(), "warmGood")).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Parse-note confirmation chips                                        */
/* ------------------------------------------------------------------ */

describe("buildParsedChips / chipPatch", () => {
  const before = log({ hanYakDoses: 1, energyLevel: 3, supplementsTaken: ["Inositol"] }, { digestion: "good" });
  const after = log(
    { hanYakDoses: 2, energyLevel: 1, cycleSignal: "cramps", supplementsTaken: ["Inositol", "Vitamin D"] },
    { digestion: "good", pelvic_twinge: true, sleep: "poor" },
  );
  const applied = [
    "hanYakDoses",
    "energyLevel",
    "cycleSignal",
    "supplementsTaken",
    "bodySignals.pelvic_twinge",
    "bodySignals.sleep",
    "bodySignals.digestion", // unchanged: no chip
    "bodySignals.mood", // not a chip field
    "rawNote", // never a chip
  ];
  const chips = buildParsedChips(applied, before, after);
  const byKey = (key: string): ParsedChip => {
    const chip = chips.find((c) => c.key === key);
    if (!chip) throw new Error(`missing chip ${key}`);
    return chip;
  };

  it("builds one active chip per field that actually changed", () => {
    expect(chips.map((c) => c.key)).toEqual([
      "hanYakDoses",
      "energyLevel",
      "cycleSignal",
      "supplement:vitamin d",
      "bodySignals.pelvic_twinge",
      "bodySignals.sleep",
    ]);
    expect(chips.every((c) => c.active)).toBe(true);
  });

  it("skips fields whose value did not change", () => {
    expect(buildParsedChips(["hanYakDoses", "cycleSignal"], before, { ...before })).toEqual([]);
  });

  it("turning a chip off restores the pre-note value; on re-applies the parsed one", () => {
    expect(chipPatch(byKey("hanYakDoses"), false, after)).toEqual({ hanYakDoses: 1 });
    expect(chipPatch(byKey("hanYakDoses"), true, after)).toEqual({ hanYakDoses: 2 });
    expect(chipPatch(byKey("energyLevel"), false, after)).toEqual({ energyLevel: 3 });
    expect(chipPatch(byKey("cycleSignal"), false, after)).toEqual({ cycleSignal: "none" });
    expect(chipPatch(byKey("cycleSignal"), true, after)).toEqual({ cycleSignal: "cramps" });
    expect(chipPatch(byKey("bodySignals.pelvic_twinge"), false, after)).toEqual({ bodySignals: { pelvic_twinge: null } });
    expect(chipPatch(byKey("bodySignals.sleep"), true, after)).toEqual({ bodySignals: { sleep: "poor" } });
  });

  it("supplement chips add or remove only that name (case-insensitive)", () => {
    const chip = byKey("supplement:vitamin d");
    expect(chipPatch(chip, false, after)).toEqual({ supplementsTaken: ["Inositol"] });
    expect(chipPatch(chip, true, log({ supplementsTaken: ["Inositol"] }))).toEqual({
      supplementsTaken: ["Inositol", "Vitamin D"],
    });
    expect(chipPatch(chip, true, log({ supplementsTaken: ["vitamin d"] }))).toEqual({ supplementsTaken: ["vitamin d"] });
  });
});

/* ------------------------------------------------------------------ */
/* Timeline regimen rows                                                */
/* ------------------------------------------------------------------ */

describe("regimenRows", () => {
  const days = Array.from({ length: 14 }, (_, i) => addDays(TODAY, i - 13));
  const from = days[0];

  it("open-ended regimen from before the window spans every column with open edges", () => {
    const [row] = regimenRows([regimen({ startedAt: "2026-10-01" })], days, TODAY);
    expect(row).toMatchObject({ start: 0, end: 13, openStart: true, openEnd: true });
  });

  it("endedAt === today is closed (not ongoing)", () => {
    const [row] = regimenRows([regimen({ startedAt: addDays(TODAY, -5), endedAt: TODAY })], days, TODAY);
    expect(row).toMatchObject({ start: 8, end: 13, openStart: false, openEnd: false });
  });

  it("an end inside the range is closed at that column", () => {
    const [row] = regimenRows([regimen({ startedAt: from, endedAt: addDays(TODAY, -3) })], days, TODAY);
    expect(row).toMatchObject({ start: 0, end: 10, openStart: false, openEnd: false });
  });

  it("an end after the range end stays open on the right", () => {
    const [row] = regimenRows([regimen({ startedAt: addDays(TODAY, -2), endedAt: addDays(TODAY, 10) })], days, TODAY);
    expect(row).toMatchObject({ start: 11, end: 13, openStart: false, openEnd: true });
  });

  it("drops regimens that end before the window or start after today", () => {
    const rows = regimenRows(
      [
        regimen({ startedAt: "2026-01-01", endedAt: addDays(from, -1) }),
        regimen({ startedAt: addDays(TODAY, 1) }),
        regimen({ startedAt: "2026-01-01", endedAt: from }),
      ],
      days,
      TODAY,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ start: 0, end: 0, openStart: true, openEnd: false });
  });

  it("returns nothing for an empty range", () => {
    expect(regimenRows([regimen({})], [], TODAY)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Settings helpers                                                     */
/* ------------------------------------------------------------------ */

describe("parseTags", () => {
  it("splits on ASCII, full-width and ideographic commas and newlines; trims; dedupes", () => {
    expect(parseTags("수족냉증, 소화，수면、 수족냉증\n 피로 ,, ")).toEqual(["수족냉증", "소화", "수면", "피로"]);
  });

  it("returns [] for blank input", () => {
    expect(parseTags("")).toEqual([]);
    expect(parseTags(" , ，\n")).toEqual([]);
  });
});

describe("sortRegimens", () => {
  it("puts active regimens first (newest start first), then closed ones (latest end first)", () => {
    const oldActive = regimen({ label: "old active", startedAt: "2026-09-01" });
    const newActive = regimen({ label: "new active", startedAt: "2026-11-01" });
    const endsToday = regimen({ label: "ends today", startedAt: "2026-08-01", endedAt: TODAY });
    const notYet = regimen({ label: "starts later", startedAt: addDays(TODAY, 3) });
    const closedEarly = regimen({ label: "closed early", startedAt: "2026-01-01", endedAt: "2026-03-01" });
    const closedLate = regimen({ label: "closed late", startedAt: "2026-04-01", endedAt: "2026-11-30" });
    const sorted = sortRegimens([closedEarly, oldActive, endsToday, closedLate, notYet, newActive], TODAY);
    expect(sorted.map((r) => r.label)).toEqual([
      "starts later",
      "new active",
      "old active",
      "ends today",
      "closed late",
      "closed early",
    ]);
  });

  it("does not mutate its input", () => {
    const input = [regimen({ startedAt: "2026-01-01", endedAt: "2026-02-01" }), regimen({ startedAt: "2026-05-01" })];
    const copy = [...input];
    sortRegimens(input, TODAY);
    expect(input).toEqual(copy);
  });
});

/* ------------------------------------------------------------------ */
/* Device-local date                                                    */
/* ------------------------------------------------------------------ */

describe("localIsoDate", () => {
  it("formats local calendar fields as YYYY-MM-DD with zero padding", () => {
    expect(localIsoDate(new Date(2026, 0, 5, 12))).toBe("2026-01-05");
    expect(localIsoDate(new Date(2026, 11, 31, 23, 59, 59))).toBe("2026-12-31");
  });

  it("uses the local date, not the UTC date, around midnight", () => {
    const justAfterMidnight = new Date(2026, 6, 1, 0, 5);
    const justBeforeMidnight = new Date(2026, 6, 1, 23, 55);
    expect(localIsoDate(justAfterMidnight)).toBe("2026-07-01");
    expect(localIsoDate(justBeforeMidnight)).toBe("2026-07-01");
  });

  it("defaults to the current time", () => {
    expect(localIsoDate()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
