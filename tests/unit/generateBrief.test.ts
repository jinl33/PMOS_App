import { afterEach, describe, expect, it, vi } from "vitest";
import { buildScenario, SYNTHETIC_CLINIC_NAME, SYNTHETIC_PHONE } from "@/db/scenarios";
import {
  BRIEF_TEMPLATES,
  CLOSINGS,
  cuedThemes,
  ENERGY_LEANINGS,
  energyLeaning,
  NOTE_THEME_CUES,
  NOTE_THEMES,
  renderObservation,
  subjectParticle,
  topicParticle,
  TREND_CLEAR,
  TREND_DIRECTIONS,
  TREND_MARKERS,
  trendChoice,
  trendStrength,
  type BriefSelection,
  type ResolvedObservation,
} from "@/lib/ai/briefText";
import {
  BRIEF_JSON_SCHEMA,
  BRIEF_PROMPT_VERSION,
  BRIEF_SYSTEM_PROMPTS,
  briefJsonSchemaFor,
  BriefSelectionSchema,
  composeFallbackBrief,
  fallbackNarrative,
  FALLBACK_MODEL_USED,
  guardNarrative,
  hasAnyChoice,
  MAX_OBSERVATIONS,
  NOTE_SNIPPET_LIMITS,
  NOTE_SNIPPET_MAX_CHARS,
  prepareBrief,
  renderClinicHeaderMd,
  renderNarrative,
  RENDERED_WEEKLY_MAX_SENTENCES,
  resolveSelection,
  runBrief,
  type BriefChoices,
  type BriefFallbackReason,
  type BriefKind,
  type NarrativeAllowance,
  type PrepareBriefInput,
  type PreparedBrief,
} from "@/lib/ai/generateBrief";
import { createMockProvider, mockBriefSelection } from "@/lib/ai/mockProvider";
import { LlmProviderError, toStandardJsonSchema, type LlmJsonRequest, type LlmProvider } from "@/lib/ai/provider";
import {
  buildScrubContext,
  findPii,
  PiiLeakError,
  toSanitizedLlmPayload,
  type SanitizedLlmPayload,
} from "@/lib/ai/sanitize";
import { addDays } from "@/lib/domain/dates";
import { computeWindowStats } from "@/lib/domain/stats";
import {
  WindowStatsSchema,
  type DailyLog,
  type IsoDate,
  type Language,
  type Regimen,
  type RegimenSummary,
  type WindowStats,
} from "@/lib/domain/types";

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const TODAY: IsoDate = "2026-12-21";
const LANGUAGES: Language[] = ["en", "ko"];
const KINDS: BriefKind[] = ["weekly_reflection", "hanuiwon_visit", "obgyn_visit"];
const CLINIC_KINDS = ["hanuiwon_visit", "obgyn_visit"] as const;

const regimen = (over: Partial<RegimenSummary>): RegimenSummary => ({
  type: "han_yak",
  label: "한약 Batch #2",
  focusTags: ["warmth"],
  startedAt: "2026-11-26",
  endedAt: null,
  isBaselinePillStop: false,
  ...over,
});

/** A 30-day window ending TODAY; `over` replaces top-level fields. */
function stats(over: Partial<WindowStats> = {}): WindowStats {
  return WindowStatsSchema.parse({
    dateFrom: "2026-11-22",
    dateTo: TODAY,
    totalDaysInWindow: 30,
    daysLogged: 22,
    daysWithoutNaturalBleed: 60,
    anchorType: "pill_stop",
    anchorDate: "2026-10-22",
    guardrailLevel: "none",
    countSuppressedReason: null,
    pillStopDate: "2026-10-22",
    hanYakAdherence: { daysWithAnyDose: 19, daysWithFullTwoDoses: 11, totalPouchesLogged: 31 },
    energyDistribution: { low: 2, steady: 9, good: 5 },
    cycleEvents: [
      { date: "2026-12-02", signal: "cramps" },
      { date: "2026-12-03", signal: "spotting" },
    ],
    constitutionalTrends: {
      firstHalf: { dateFrom: "2026-11-22", dateTo: "2026-12-06", totalDays: 15, daysLogged: 11, coldHandsFeet: 6, lowerAbdomenCold: 3, digestionGood: 4, sleepGood: 5, bloating: 2, pelvicTwinge: 1 },
      secondHalf: { dateFrom: "2026-12-07", dateTo: TODAY, totalDays: 15, daysLogged: 11, coldHandsFeet: 3, lowerAbdomenCold: 3, digestionGood: 6, sleepGood: 5, bloating: 2, pelvicTwinge: 2 },
      delta: { coldHandsFeet: -3, lowerAbdomenCold: 0, digestionGood: 2, sleepGood: 0, bloating: 0, pelvicTwinge: 1 },
      rateDelta: { coldHandsFeet: -0.27, lowerAbdomenCold: 0, digestionGood: 0.18, sleepGood: 0.04, bloating: -0.04, pelvicTwinge: null },
    },
    supplementDays: [
      { name: "Inositol", days: 12 },
      { name: "Vitamin D", days: 1 },
    ],
    activeRegimens: [
      regimen({ label: "한약 Batch #1", startedAt: "2026-10-27", endedAt: "2026-11-25" }),
      regimen({ type: "supplement", label: "Inositol", focusTags: [], startedAt: "2026-11-01" }),
      regimen({}),
    ],
    regimenChanges: [
      { date: "2026-11-25", kind: "ended", regimen: regimen({ label: "한약 Batch #1", startedAt: "2026-10-27", endedAt: "2026-11-25" }) },
      { date: "2026-11-26", kind: "started", regimen: regimen({}) },
    ],
    ...over,
  });
}

/** Header-relevant variants (SPEC §4.1 / AGENTS.md M3). */
const VARIANTS = {
  none: stats(),
  soft_info: stats({ daysWithoutNaturalBleed: 80, guardrailLevel: "soft_info" }),
  nudge: stats({ daysWithoutNaturalBleed: 92, guardrailLevel: "obgyn_check_nudge", anchorDate: "2026-09-20", pillStopDate: "2026-09-20" }),
  suppressed: stats({
    daysWithoutNaturalBleed: null,
    anchorType: null,
    anchorDate: null,
    countSuppressedReason: "active_pill_regimen",
    pillStopDate: null,
    activeRegimens: [regimen({ type: "western_med", label: "Oral Contraceptive", focusTags: [], startedAt: "2026-01-01", isBaselinePillStop: true })],
    regimenChanges: [],
    cycleEvents: [],
    supplementDays: [],
  }),
  no_data: stats({
    daysLogged: 0,
    daysWithoutNaturalBleed: null,
    anchorType: null,
    anchorDate: null,
    pillStopDate: null,
    hanYakAdherence: { daysWithAnyDose: 0, daysWithFullTwoDoses: 0, totalPouchesLogged: 0 },
    energyDistribution: { low: 0, steady: 0, good: 0 },
    cycleEvents: [],
    supplementDays: [],
    activeRegimens: [],
    regimenChanges: [],
  }),
} satisfies Record<string, WindowStats>;

/** A window with no logs at all: nothing for the LLM to select. */
const EMPTY_WINDOW: WindowStats = {
  ...VARIANTS.no_data,
  constitutionalTrends: {
    ...VARIANTS.no_data.constitutionalTrends,
    rateDelta: { coldHandsFeet: null, lowerAbdomenCold: null, digestionGood: null, sleepGood: null, bloating: null, pelvicTwinge: null },
  },
};

/** The seed scenario as domain rows (ids/timestamps are synthetic). */
function seed(name: "transition-60" | "guardrail-92") {
  const s = buildScenario(name, TODAY);
  const regimens: Regimen[] = s.regimens.map((r, i) => ({
    ...r,
    id: `00000000-0000-4000-8000-00000000000${i}`,
    createdAt: "2026-01-01T00:00:00.000Z",
  }));
  const logs: DailyLog[] = s.logs.map((l) => ({
    ...l,
    llmParsedJson: null,
    userVerified: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }));
  return { regimens, logs, ctx: buildScrubContext(regimens) };
}

function seedInput(kind: BriefKind, language: Language, name: "transition-60" | "guardrail-92" = "guardrail-92"): PrepareBriefInput {
  const { regimens, logs, ctx } = seed(name);
  const lookbackDays = kind === "weekly_reflection" ? 7 : 30;
  return {
    kind,
    language,
    lookbackDays,
    stats: computeWindowStats({ dateFrom: addDays(TODAY, -(lookbackDays - 1)), dateTo: TODAY, logs, regimens }),
    notes: logs.map((l) => ({ logDate: l.logDate, rawNote: l.rawNote ?? "" })),
    ctx,
  };
}

const baseInput = (over: Partial<PrepareBriefInput> = {}): PrepareBriefInput => ({
  kind: "obgyn_visit",
  language: "en",
  lookbackDays: 30,
  stats: stats(),
  notes: [
    { logDate: "2026-12-01", rawNote: "아침 한약만 먹음, 오후에 좀 피곤함" },
    { logDate: "2026-12-03", rawNote: "소량 출혈 조금 있었음 (spotting 정도)" },
  ],
  ctx: buildScrubContext([{ clinicName: SYNTHETIC_CLINIC_NAME }]),
  ...over,
});

interface BriefPayloadJson {
  kind: BriefKind;
  language: Language;
  promptVersion: string;
  task: string;
  stats: {
    rateDelta: WindowStats["constitutionalTrends"]["rateDelta"];
    energyDistribution: WindowStats["energyDistribution"];
  };
  choices: {
    markers: string[];
    directions: string[];
    energyLeanings: string[];
    themes: string[];
    supplementNames: string[];
    closings: string[];
  };
  noteSnippets: string[];
}
/** WindowStats fields the deterministic header owns; the LLM payload never carries them. */
const HEADER_ONLY_FIELDS = [
  "daysWithoutNaturalBleed",
  "anchorType",
  "anchorDate",
  "guardrailLevel",
  "countSuppressedReason",
  "pillStopDate",
] as const;
const payloadOf = (p: PreparedBrief) => JSON.parse(p.payload.json) as BriefPayloadJson;
const allowance = (numbers: number[], names: string[] = []): NarrativeAllowance => ({ numbers: new Set(numbers), names });
/** What a fallback template may state: the two counts it renders. */
const templateAllowance = (s: WindowStats) => allowance([s.daysLogged, s.totalDaysInWindow]);
/** Resolves a selection that must pass the cross-check. */
const resolved = (selection: BriefSelection, c: BriefChoices) => {
  const r = resolveSelection(selection, c);
  if (r === null) throw new Error("expected the selection to resolve");
  return r;
};

function spyProvider(impl: (req: LlmJsonRequest) => Promise<unknown>): LlmProvider & { calls: LlmJsonRequest[] } {
  const calls: LlmJsonRequest[] = [];
  return {
    name: "spy",
    model: "spy-1",
    calls,
    generateJson: (req) => {
      calls.push(req);
      return impl(req);
    },
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

/* ------------------------------------------------------------------ */
/* Prompts                                                             */
/* ------------------------------------------------------------------ */

describe("brief prompts and schema", () => {
  it.each(KINDS.flatMap((k) => LANGUAGES.map((l) => [k, l] as const)))("%s/%s prompt asks for JSON selections only", (kind, language) => {
    const prompt = BRIEF_SYSTEM_PROMPTS[kind][language];
    for (const rule of [
      "You never write sentences: code renders every sentence from your selection. Respond with JSON only:",
      '{"observations": [1 to 3 items], "closing": optional, one of choices.closings}',
      '{"kind": "trend", "marker": one of choices.markers, "direction": "more_often" | "less_often" | "about_the_same"}',
      '"more_often" when rateDelta >= 0.05, "less_often" when rateDelta <= -0.05, otherwise "about_the_same"',
      '{"kind": "energy", "leaning": the single value in choices.energyLeanings}',
      "offered only when one energyDistribution count is strictly larger than the other two; on a tie the list is empty, so skip energy.",
      '{"kind": "note_theme", "theme": one of choices.themes}: only themes the snippets mention are offered',
      '{"kind": "supplement_logged", "name": one of choices.supplementNames, copied exactly}',
      "Never select the same marker, theme or name twice, and add no other fields.",
    ]) {
      expect(prompt).toContain(rule);
    }
    // Every theme is described to the model.
    for (const theme of NOTE_THEMES) expect(prompt).toContain(`${theme} (`);
    expect(prompt).toContain(language === "ko" ? "The summary is shown in Korean" : "The summary is shown in English");
    // NIT 4: no prose-writing rules and no example sentence with a number in it.
    expect(prompt).not.toMatch(/19 days|\bnarrative\b|sentences? (?:long|max)|3–5 sentences|never more than 3/iu);
    // The prompt invites body observations only: no logging frequency, cycle or pregnancy topics.
    expect(prompt).not.toMatch(/consistency|spotting|cramping|period|pregnan|ovulat/iu);
  });

  it("asks for 1–3 enum selections plus an optional closing (OpenAPI dialect for Gemini)", () => {
    const str = (values: readonly string[]) => ({ type: "string", enum: [...values] });
    expect(BRIEF_JSON_SCHEMA).toEqual({
      type: "object",
      properties: {
        observations: {
          type: "array",
          minItems: 1,
          maxItems: 3,
          items: {
            anyOf: [
              {
                type: "object",
                properties: { kind: str(["trend"]), marker: str(TREND_MARKERS), direction: str(TREND_DIRECTIONS) },
                required: ["kind", "marker", "direction"],
              },
              { type: "object", properties: { kind: str(["energy"]), leaning: str(ENERGY_LEANINGS) }, required: ["kind", "leaning"] },
              { type: "object", properties: { kind: str(["note_theme"]), theme: str(NOTE_THEMES) }, required: ["kind", "theme"] },
              {
                type: "object",
                properties: { kind: str(["supplement_logged"]), name: { type: "string" } },
                required: ["kind", "name"],
              },
            ],
          },
        },
        closing: str(CLOSINGS),
      },
      required: ["observations"],
    });
    expect(MAX_OBSERVATIONS).toBe(3);
    expect(RENDERED_WEEKLY_MAX_SENTENCES).toBe(5);
    expect(BRIEF_PROMPT_VERSION).toBe("v5");
    expect(FALLBACK_MODEL_USED).toBe("fallback-template");
  });

  it("each request narrows the schema to the prepared choices (N5); a kind with nothing to offer leaves the anyOf", () => {
    const str = (values: readonly string[]) => ({ type: "string", enum: [...values] });
    const prepared = prepareBrief(baseInput());
    type Narrowed = { properties: { observations: { items: { anyOf: Array<{ properties: Record<string, unknown> }> } } } };
    const branches = (c: BriefChoices) => (briefJsonSchemaFor(c) as Narrowed).properties.observations.items.anyOf.map((b) => b.properties);
    expect(branches(prepared.choices)).toEqual([
      { kind: str(["trend"]), marker: str(["coldHandsFeet", "lowerAbdomenCold", "digestionGood", "sleepGood", "bloating"]), direction: str(TREND_DIRECTIONS) },
      { kind: str(["energy"]), leaning: str(["steady"]) },
      { kind: str(["note_theme"]), theme: str(["lower_energy", "everyday_moments"]) },
      { kind: str(["supplement_logged"]), name: str(["Inositol", "Vitamin D"]) },
    ]);
    // Same envelope as the contract shape.
    expect({ ...briefJsonSchemaFor(prepared.choices), properties: {} }).toEqual({ ...BRIEF_JSON_SCHEMA, properties: {} });
    const none: BriefChoices = {
      rateDelta: { coldHandsFeet: null, lowerAbdomenCold: null, digestionGood: null, sleepGood: null, bloating: null, pelvicTwinge: null },
      energyLeaning: null,
      themes: [],
      supplements: [{ name: "Inositol", display: "Inositol" }],
    };
    expect(branches(none)).toEqual([{ kind: str(["supplement_logged"]), name: str(["Inositol"]) }]);
    expect(branches({ ...none, supplements: [], themes: ["everyday_moments"] })).toEqual([{ kind: str(["note_theme"]), theme: str(["everyday_moments"]) }]);
    // Enums survive the Ollama conversion of a narrowed schema too.
    expect(toStandardJsonSchema(briefJsonSchemaFor(none))).toEqual(briefJsonSchemaFor(none));
  });

  it("enums survive toStandardJsonSchema (Ollama format), including inside anyOf", () => {
    const standard = toStandardJsonSchema(BRIEF_JSON_SCHEMA) as {
      properties: { observations: { items: { anyOf: Array<{ properties: Record<string, { type: unknown; enum?: string[] }> }> } }; closing: { enum: string[] } };
    };
    const [trend, energy, theme, supplement] = standard.properties.observations.items.anyOf;
    expect(trend.properties.marker).toEqual({ type: "string", enum: [...TREND_MARKERS] });
    expect(trend.properties.direction).toEqual({ type: "string", enum: [...TREND_DIRECTIONS] });
    expect(energy.properties.leaning).toEqual({ type: "string", enum: [...ENERGY_LEANINGS] });
    expect(theme.properties.theme).toEqual({ type: "string", enum: [...NOTE_THEMES] });
    expect(supplement.properties.name).toEqual({ type: "string" });
    expect(standard.properties.closing.enum).toEqual([...CLOSINGS]);
    // anyOf branches are converted too (OpenAPI nullable → JSON Schema type arrays).
    expect(toStandardJsonSchema({ anyOf: [{ type: "string", nullable: true }, { type: "integer" }] })).toEqual({
      anyOf: [{ type: ["string", "null"] }, { type: "integer" }],
    });
    expect(toStandardJsonSchema({ anyOf: "not a list" })).toEqual({ anyOf: "not a list" });
  });

  it("themes, closings and directions are fixed, calm and non-medical", () => {
    expect([...NOTE_THEMES]).toEqual([
      "restful_sleep",
      "lighter_sleep",
      "easier_digestion",
      "heavier_digestion",
      "warmer_hands",
      "colder_hands",
      "steadier_energy",
      "lower_energy",
      "calmer_days",
      "busier_days",
      "warm_meals",
      "gentle_movement",
      "everyday_moments",
    ]);
    expect([...CLOSINGS]).toEqual(["thank_you", "rest_well", "be_gentle"]);
    expect([...TREND_DIRECTIONS]).toEqual(["more_often", "less_often", "about_the_same"]);
    expect([...ENERGY_LEANINGS]).toEqual(["low", "steady", "good"]);
    for (const theme of NOTE_THEMES) expect(theme).not.toMatch(/cycle|period|bleed|pregnan|ovulat|fertil|symptom|pain|diagnos/iu);
  });
});

/* ------------------------------------------------------------------ */
/* prepareBrief                                                        */
/* ------------------------------------------------------------------ */

describe("prepareBrief payload", () => {
  it.each(KINDS.flatMap((k) => LANGUAGES.map((l) => [k, l] as const)))(
    "%s/%s from seed data is PII-free with no ids or timestamps",
    (kind, language) => {
      const input = seedInput(kind, language);
      const prepared = prepareBrief(input);
      const sent = payloadOf(prepared);
      expect(findPii(sent, input.ctx)).toEqual([]);
      expect(Object.keys(sent)).toEqual(["choices", "kind", "language", "noteSnippets", "promptVersion", "stats", "task"]);
      expect(sent.task).toBe(kind === "weekly_reflection" ? "weekly_brief" : "clinic_brief");
      expect(sent.promptVersion).toBe("v5");
      // No dates at all (SPEC §5.2): no ISO date anywhere in the payload.
      expect(prepared.payload.json).not.toMatch(/\d{4}-\d{2}-\d{2}/u);
      expect(prepared.payload.json).not.toMatch(/"(?:dateFrom|dateTo|startedAt|endedAt|date|isBaselinePillStop)"/u);
      for (const leak of [SYNTHETIC_CLINIC_NAME, SYNTHETIC_PHONE, "00000000-0000", "createdAt", "updatedAt", "clinicName", "T00:00:00"]) {
        expect(prepared.payload.json).not.toContain(leak);
      }
      expect(prepared.payload.json).not.toMatch(/\d{10,}/u);
      expect(prepared).toMatchObject({ kind, language, lookbackDays: input.lookbackDays });
      expect(prepared.headerMd === "").toBe(kind === "weekly_reflection");
    },
  );

  it.each(KINDS)("%s payload stats: rate deltas and the energy distribution only (no logging counts, dates, header fields or regimens)", (kind) => {
    const s = stats({ cycleEvents: [{ date: "2026-12-02", signal: "cramps" }, { date: "2026-12-03", signal: "spotting" }] });
    const prepared = prepareBrief(baseInput({ kind, stats: s, notes: [] }));
    const sent = payloadOf(prepared);
    expect(sent.stats).toEqual({ energyDistribution: s.energyDistribution, rateDelta: s.constitutionalTrends.rateDelta });
    // No logging counts (daysLogged, totalDaysInWindow, per-half counts), 한약 adherence, deltas or regimens.
    for (const field of [
      "daysLogged",
      "totalDaysInWindow",
      "totalDays",
      "firstHalf",
      "secondHalf",
      "delta",
      "hanYakAdherence",
      "daysWithAnyDose",
      "totalPouchesLogged",
      "supplementDays",
      "days",
      "activeRegimens",
      "regimenChanges",
      "constitutionalTrends",
      ...HEADER_ONLY_FIELDS,
      "cycleEvents",
      "cycleSignals",
      "cramps",
      "spotting",
      "window",
    ]) {
      expect(prepared.payload.json).not.toContain(`"${field}"`);
    }
    for (const label of ["한약 Batch #1", "한약 Batch #2"]) expect(prepared.payload.json).not.toContain(label);
    // No date of any kind and no count the narrative could restate.
    for (const date of ["2026-11-22", "2026-12-21", "2026-12-06", "2026-12-07", "2026-10-27", "2026-11-25", "2026-11-26", "2026-11-01", "2026-10-22", "2026-12-02", "2026-12-03"]) {
      expect(prepared.payload.json).not.toContain(date);
    }
    expect(prepared.payload.json).not.toMatch(/:(?:22|30|19|31|11|12)[,}]/u);
    // The digest still covers the RAW stats: header-only fields and logging counts change it.
    expect(prepareBrief(baseInput({ kind, stats: { ...s, pillStopDate: "2026-10-23" }, notes: [] })).inputDigest).not.toBe(prepared.inputDigest);
    expect(prepareBrief(baseInput({ kind, stats: { ...s, daysLogged: 21 }, notes: [] })).inputDigest).not.toBe(prepared.inputDigest);
  });

  it("offers only what can pass the cross-check: known markers, the strict energy top, cued themes, offered names", () => {
    const prepared = prepareBrief(baseInput());
    expect(payloadOf(prepared).choices).toEqual({
      // pelvicTwinge has a null rateDelta.
      markers: ["coldHandsFeet", "lowerAbdomenCold", "digestionGood", "sleepGood", "bloating"],
      directions: [...TREND_DIRECTIONS],
      energyLeanings: ["steady"],
      // "아침 한약만 먹음, 오후에 좀 피곤함" cues lower_energy; the spotting note is dropped.
      themes: ["lower_energy", "everyday_moments"],
      supplementNames: ["Inositol", "Vitamin D"],
      closings: [...CLOSINGS],
    });
    // The server-side choices mirror the payload, plus the display names.
    expect(prepared.choices).toEqual({
      rateDelta: stats().constitutionalTrends.rateDelta,
      energyLeaning: "steady",
      themes: ["lower_energy", "everyday_moments"],
      supplements: [
        { name: "Inositol", display: "Inositol" },
        { name: "Vitamin D", display: "Vitamin D" },
      ],
    });
    // A tie offers no energy; no snippets offer no theme.
    const tied = prepareBrief(baseInput({ stats: stats({ energyDistribution: { low: 4, steady: 1, good: 4 } }), notes: [] }));
    expect(payloadOf(tied).choices).toMatchObject({ energyLeanings: [], themes: [] });
    expect(tied.choices).toMatchObject({ energyLeaning: null, themes: [] });
  });

  it("supplement names: sanitized for the LLM, raw (cleaned) for display; distinct, sorted; names failing the guard are never offered", () => {
    const s = stats({
      supplementDays: [
        { name: "Vitamin D", days: 2 },
        { name: `${SYNTHETIC_CLINIC_NAME} 처방 ${SYNTHETIC_PHONE}`, days: 1 },
        { name: "Inositol", days: 12 },
        { name: "Inositol ", days: 1 },
        { name: " Vitamin \t D ", days: 1 },
        { name: "Magnesium <glycinate>", days: 2 },
        { name: "<>", days: 1 },
        { name: "Prenatal multi", days: 3 },
        { name: "Folate 12/3", days: 1 },
        { name: "임신 준비 영양제", days: 1 },
        { name: "PCOS tea", days: 1 },
        { name: "   ", days: 1 },
      ],
    });
    for (const language of LANGUAGES) {
      const prepared = prepareBrief(baseInput({ language, stats: s, notes: [] }));
      // N3: inner whitespace collapses, so "Vitamin \t D" is the same offered name.
      expect(payloadOf(prepared).choices.supplementNames).toEqual(["Inositol", "Magnesium <glycinate>", "Vitamin D", "[clinic] 처방 [phone]"]);
      // N2: the display name is the user's own, without "<" / ">" and never a placeholder.
      expect(prepared.choices.supplements).toEqual([
        { name: "Inositol", display: "Inositol" },
        { name: "Magnesium <glycinate>", display: "Magnesium glycinate" },
        { name: "Vitamin D", display: "Vitamin D" },
        { name: "[clinic] 처방 [phone]", display: `${SYNTHETIC_CLINIC_NAME} 처방 ${SYNTHETIC_PHONE}` },
      ]);
      expect(prepared.payload.json).not.toMatch(/Prenatal|12\/3|임신|PCOS/u);
      expect(prepared.payload.json).not.toContain(SYNTHETIC_CLINIC_NAME);
      // The header (user + clinician only) keeps the raw names.
      expect(prepared.headerMd).toContain("Prenatal multi");
    }
  });

  it("selects window notes only, non-empty, newest first up to the cap, then sends them oldest first", () => {
    const letters = "abcdefghij";
    const notes = [
      { logDate: "2026-11-21", rawNote: "before the window" },
      { logDate: "2026-12-22", rawNote: "after the window" },
      { logDate: "2026-12-05", rawNote: "   " },
      ...Array.from({ length: 10 }, (_, i) => ({ logDate: addDays("2026-12-10", i), rawNote: `note ${letters[i]}` })),
      { logDate: "2026-12-19", rawNote: "same day b" },
      { logDate: "2026-12-19", rawNote: "same day a" },
    ];
    const weekly = payloadOf(prepareBrief(baseInput({ kind: "weekly_reflection", lookbackDays: 7, notes })));
    // Text only (no dates), oldest first; same-day notes ordered by text.
    expect(weekly.noteSnippets).toEqual(["note f", "note g", "note h", "note i", "note j", "same day a", "same day b"]);
    const clinic = payloadOf(prepareBrief(baseInput({ notes })));
    expect(clinic.noteSnippets).toHaveLength(12);
    expect(clinic.noteSnippets[0]).toBe("note a");
    expect(NOTE_SNIPPET_LIMITS).toEqual({ weekly_reflection: 7, hanuiwon_visit: 20, obgyn_visit: 20 });
  });

  it("caps clinic notes at 20 and drops notes that sanitize or filter to nothing", () => {
    const letters = "abcdefghijklmnopqrstuvwxy";
    const notes = Array.from({ length: 25 }, (_, i) => ({ logDate: addDays("2026-11-25", i), rawNote: `n${letters[i]}` }));
    notes.push({ logDate: TODAY, rawNote: "\u200b\u200b" }, { logDate: TODAY, rawNote: "생리 시작" }, { logDate: TODAY, rawNote: "Day 92." });
    const sent = payloadOf(prepareBrief(baseInput({ kind: "hanuiwon_visit", notes })));
    expect(sent.noteSnippets).toHaveLength(20);
    expect(sent.noteSnippets.at(-1)).toBe("ny");
  });

  it.each<[string, string]>([
    // A SENTENCE (split only on . ! ? 。 ！ ？ and line breaks) that hits the topic-ban, pregnancy
    // or date rules is dropped whole; digit + counter tokens are masked per token.
    ["오늘 생리 시작, 양 많음, 배 아픔. 손발이 차가움", "손발이 차가움"],
    ["Day 92, 생리 시작한 듯. 손발이 차가움", "손발이 차가움"],
    ["92일째 한약 2포 먹음", "# 한약 # 먹음"],
    ["12/3 이후로 잠을 푹 잤다", ""],
    ["12.3 이후로 잠을 푹 잤다", "# 이후로 잠을 푹 잤다"],
    ["생리 2.5일째 지속. 손발이 차가움", "손발이 차가움"],
    ["Took 2.5g of magnesium. Slept well", "Took # of magnesium. Slept well"],
    ["마그네슘 500mg, 비타민D 1000IU 먹음", "마그네슘 #, 비타민D # 먹음"],
    ["period came back today, slept well", ""],
    ["period came back today. Slept well", "Slept well"],
    ["Spotting a little; warm soup at lunch!", ""],
    ["Spotting a little! Warm soup at lunch", "Warm soup at lunch"],
    ["임신 테스트 해 봄. 저녁에 산책함", "저녁에 산책함"],
    ["pregnancy test negative, tired", ""],
    ["AF showed up\nfelt calm after yoga", "felt calm after yoga"],
    ["생리통 심함？ 그래도 산책함", "그래도 산책함"],
    ["3 pouches today, 2 times walked 30 minutes", "# today, # walked # minutes"],
    ["Slept 7h, felt rested on day 5", "Slept #h, felt rested on #"],
    ["오늘 컨디션 좋음", "오늘 컨디션 좋음"],
    ["\u0663 days of warm hands", "# of warm hands"],
    ["2026년 12월 3일 배 아픔. 소화 편함", "소화 편함"],
  ])("filters snippet %j → %j", (rawNote, expected) => {
    const sent = payloadOf(prepareBrief(baseInput({ kind: "weekly_reflection", lookbackDays: 7, notes: [{ logDate: TODAY, rawNote }] })));
    expect(sent.noteSnippets).toEqual(expected === "" ? [] : [expected]);
  });

  it("no topic-banned or dated snippet text reaches the payload, on seed data either", () => {
    for (const name of ["transition-60", "guardrail-92"] as const) {
      for (const kind of KINDS) {
        const snippets = payloadOf(prepareBrief(seedInput(kind, "en", name))).noteSnippets;
        expect(snippets.length).toBeGreaterThan(0);
        expect(snippets.join("\n")).not.toMatch(/생리|출혈|월경|배란|임신|spotting|period|bleed|pregnan|ovulat|\d/iu);
      }
    }
  });

  it(`sanitizes and truncates each note to ${NOTE_SNIPPET_MAX_CHARS} chars`, () => {
    const long = `${SYNTHETIC_CLINIC_NAME} 다녀옴 ${SYNTHETIC_PHONE} ${"손발이 차가움 ".repeat(60)}`;
    const ctx = buildScrubContext([{ clinicName: SYNTHETIC_CLINIC_NAME }]);
    const [snippet] = payloadOf(prepareBrief(baseInput({ notes: [{ logDate: "2026-12-01", rawNote: long }], ctx }))).noteSnippets;
    expect(snippet.length).toBeLessThanOrEqual(NOTE_SNIPPET_MAX_CHARS);
    expect(snippet.startsWith("[clinic] 다녀옴 [phone] 손발이")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
  });

  it("N6: filters first, then caps, so a long dropped sentence never crowds out what follows it", () => {
    const rawNote = `생리 시작 ${"아랫배가 묵직하고 ".repeat(30)}. 저녁에 산책함`;
    expect(rawNote.length).toBeGreaterThan(NOTE_SNIPPET_MAX_CHARS);
    expect(payloadOf(prepareBrief(baseInput({ notes: [{ logDate: TODAY, rawNote }] }))).noteSnippets).toEqual(["저녁에 산책함"]);
  });

  it("themes are offered only when a filtered snippet carries a cue (everyday_moments: any snippet)", () => {
    const themesFor = (rawNote: string) => prepareBrief(baseInput({ notes: [{ logDate: TODAY, rawNote }] })).choices.themes;
    expect(themesFor("잠을 푹 잤고 저녁에 산책함. 속이 편했음")).toEqual(["restful_sleep", "easier_digestion", "gentle_movement", "everyday_moments"]);
    expect(themesFor("slept well, warm soup for dinner")).toEqual(["restful_sleep", "warm_meals", "everyday_moments"]);
    expect(themesFor("새 batch 받아옴")).toEqual(["everyday_moments"]);
    // A cue inside a dropped sentence does not count.
    expect(themesFor("생리 때문에 피곤함. 새 batch 받아옴")).toEqual(["everyday_moments"]);
    expect(cuedThemes([])).toEqual([]);
    for (const [theme, cue] of Object.entries(NOTE_THEME_CUES)) {
      expect(cue.flags, theme).toContain("u");
      expect(cue.global, theme).toBe(false);
    }
  });

  it("throws PiiLeakError when the payload still fails assertNoPii (e.g. a 10-digit count)", () => {
    const bad = stats({ energyDistribution: { low: 1234567890, steady: 1, good: 1 } });
    expect(() => prepareBrief(baseInput({ stats: bad }))).toThrow(PiiLeakError);
  });

  it("is pure: same input, same output; inputs are not mutated", () => {
    const input = seedInput("hanuiwon_visit", "ko");
    const before = JSON.stringify(input);
    const a = prepareBrief(input);
    const b = prepareBrief(structuredClone({ ...input, ctx: input.ctx }));
    expect(b.payload.json).toBe(a.payload.json);
    expect(b.headerMd).toBe(a.headerMd);
    expect(b.inputDigest).toBe(a.inputDigest);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe("prepareBrief inputDigest", () => {
  const digest = (over: Partial<PrepareBriefInput> = {}) => prepareBrief(baseInput(over)).inputDigest;

  it("is a sha256 hex digest, stable across note order and object key order", () => {
    const base = digest();
    expect(base).toMatch(/^[0-9a-f]{64}$/u);
    expect(digest()).toBe(base);
    expect(digest({ notes: [...baseInput().notes].reverse() })).toBe(base);
    const reordered = Object.fromEntries(Object.entries(stats()).reverse()) as WindowStats;
    expect(digest({ stats: reordered })).toBe(base);
  });

  it.each<[string, Partial<PrepareBriefInput>]>([
    ["a regimen label", { stats: stats({ activeRegimens: [regimen({ label: "한약 Batch #3" })] }) }],
    ["a raw label that sanitizes the same way", { stats: stats({ activeRegimens: [regimen({ label: "한약 Batch #2 " })] }) }],
    ["a note", { notes: [{ logDate: "2026-12-01", rawNote: "아침 한약만 먹음" }] }],
    ["a stats count", { stats: stats({ daysLogged: 23 }) }],
    ["a rateDelta", { stats: stats({ constitutionalTrends: { ...stats().constitutionalTrends, rateDelta: { ...stats().constitutionalTrends.rateDelta, sleepGood: 0.05 } } }) }],
    ["the language", { language: "ko" }],
    ["the kind", { kind: "hanuiwon_visit" }],
    ["the lookback", { lookbackDays: 60 }],
  ])("changes with %s", (_label, over) => {
    expect(digest(over)).not.toBe(digest());
  });
});

/* ------------------------------------------------------------------ */
/* Clinic header                                                       */
/* ------------------------------------------------------------------ */

describe("renderClinicHeaderMd", () => {
  const NUDGE_EN =
    "It has been 92 days without a natural period. Alongside continuing your current 한약 care, medical guidelines recommend checking in with an OB/GYN for a quick uterine lining check.";
  const NUDGE_KO =
    "자연 생리 없이 92일이 지났어요. 지금의 한약 치료를 이어 가면서, 의학 가이드라인은 산부인과에서 간단한 자궁내막 확인을 받아 보시길 권해요.";

  it.each(
    Object.entries(VARIANTS).flatMap(([variant, s]) =>
      CLINIC_KINDS.flatMap((kind) => LANGUAGES.map((language) => [variant, kind, language, s] as const)),
    ),
  )("%s · %s · %s never renders null, N/A, undefined or an empty cell", (_variant, kind, language, s) => {
    const md = renderClinicHeaderMd(s, kind, language, 30);
    expect(md).not.toMatch(/\bnull\b|N\/A|undefined|NaN|Day null/u);
    expect(md).not.toMatch(/\|[ \t]*\|/u);
    expect(md.startsWith("# ")).toBe(true);
  });

  it("en summary table: count, anchor, 한약 adherence, energy, regimens, cycle events", () => {
    const md = renderClinicHeaderMd(VARIANTS.none, "obgyn_visit", "en", 30);
    for (const line of [
      "# OB/GYN Visit Brief",
      "Last 30 days: 2026-11-22 to 2026-12-21 · 22 days logged",
      "| Days without natural bleed | 60 days |",
      "| Count starts from | Pill stop · 2026-10-22 |",
      "| 한약: days with any dose | 19 of 30 days |",
      "| 한약: full two-dose days | 11 of 30 days |",
      "| 한약: pouches logged | 31 over 30 days |",
      "| Energy (low · steady · good) | 2 · 9 · 5 days |",
      "| Active regimens | 한약 Batch #1 (2026-10-27 to 2026-11-25); Inositol (since 2026-11-01); 한약 Batch #2 (since 2026-11-26) |",
      "| Cycle events | 2026-12-02 cramps / twinge; 2026-12-03 spotting |",
    ]) {
      expect(md).toContain(line);
    }
    expect(md).not.toContain("> ");
    expect(md).not.toContain("Note:");
  });

  // SPEC §5.3: the narrative may not mention cycle topics, so the deterministic header carries them.
  it.each(CLINIC_KINDS.flatMap((kind) => LANGUAGES.map((language) => [kind, language] as const)))(
    "%s · %s header lists every in-window cycle event with its date (never sent to the LLM)",
    (kind, language) => {
      const s = stats({
        cycleEvents: [
          { date: "2026-11-30", signal: "withdrawal_bleed" },
          { date: "2026-12-02", signal: "cramps" },
          { date: "2026-12-03", signal: "spotting" },
          { date: "2026-12-15", signal: "natural_period" },
        ],
      });
      const prepared = prepareBrief(baseInput({ kind, language, stats: s, notes: [] }));
      expect(prepared.headerMd).toContain(
        language === "en"
          ? "| Cycle events | 2026-11-30 withdrawal bleed; 2026-12-02 cramps / twinge; 2026-12-03 spotting; 2026-12-15 natural period |"
          : "| 주기 신호 | 2026-11-30 소퇴성 출혈; 2026-12-02 통증·찌릿함; 2026-12-03 부정출혈(스포팅); 2026-12-15 자연 생리 |",
      );
      for (const date of ["2026-11-30", "2026-12-02", "2026-12-03", "2026-12-15"]) expect(prepared.payload.json).not.toContain(date);
      expect(prepared.payload.json).not.toMatch(/withdrawal_bleed|natural_period|spotting|cramps/u);
    },
  );

  it("ko summary table mirrors the en rows", () => {
    const md = renderClinicHeaderMd(VARIANTS.none, "hanuiwon_visit", "ko", 30);
    for (const line of [
      "# 한의원 진료 준비 요약",
      "최근 30일: 2026-11-22 ~ 2026-12-21 · 22일 기록",
      "| 자연 생리 없이 지난 일수 | 60일 |",
      "| 기준일 | 피임약 중단 · 2026-10-22 |",
      "| 한약: 한 번이라도 복용한 날 | 30일 중 19일 |",
      "| 한약: 두 번 모두 복용한 날 | 30일 중 11일 |",
      "| 한약: 기록된 포 수 | 30일 동안 31포 |",
      "| 에너지 (낮음 · 보통 · 좋음) | 2 · 9 · 5일 |",
      "| 현재 한약 차수 | 한약 Batch #2 · 2026-11-26부터 |",
      "| 주기 신호 | 2026-12-02 통증·찌릿함; 2026-12-03 부정출혈(스포팅) |",
    ]) {
      expect(md).toContain(line);
    }
  });

  it("obgyn_check_nudge: mandatory top callout on the OB/GYN brief (SPEC text), calm note on the 한의원 brief", () => {
    const obEn = renderClinicHeaderMd(VARIANTS.nudge, "obgyn_visit", "en", 30);
    expect(obEn.split("\n\n").slice(0, 2)).toEqual(["# OB/GYN Visit Brief", `> ${NUDGE_EN}`]);
    const obKo = renderClinicHeaderMd(VARIANTS.nudge, "obgyn_visit", "ko", 30);
    expect(obKo.split("\n\n").slice(0, 2)).toEqual(["# 산부인과 진료 준비 요약", `> ${NUDGE_KO}`]);

    const hanEn = renderClinicHeaderMd(VARIANTS.nudge, "hanuiwon_visit", "en", 30);
    expect(hanEn).toContain(`\n\nNote: ${NUDGE_EN}\n\n`);
    expect(hanEn).not.toContain("> ");
    expect(renderClinicHeaderMd(VARIANTS.nudge, "hanuiwon_visit", "ko", 30)).toContain(`참고: ${NUDGE_KO}`);
  });

  it("soft_info (75–89): a calm informational note in both briefs, no callout", () => {
    for (const kind of CLINIC_KINDS) {
      const en = renderClinicHeaderMd(VARIANTS.soft_info, kind, "en", 30);
      expect(en).toContain(
        "Note: It has been 80 days without a natural period, approaching the 90-day mark. This is shared for information only.",
      );
      expect(en).not.toContain("> ");
      expect(en).not.toContain("uterine lining");
      expect(renderClinicHeaderMd(VARIANTS.soft_info, kind, "ko", 30)).toContain(
        "참고: 자연 생리 없이 80일이 지났어요. 90일에 가까워지고 있어요. 참고용 안내예요.",
      );
    }
  });

  it("active pill regimen: the count is paused (stated), never Day null", () => {
    const en = renderClinicHeaderMd(VARIANTS.suppressed, "obgyn_visit", "en", 30);
    expect(en).toContain("| Days without natural bleed | Count paused while the pill regimen is active (no count yet) |");
    expect(en).toContain("| Count starts from | Not set while the pill regimen is active |");
    expect(en).toContain("| Pill stop date | Pill regimen still active |");
    expect(en).not.toContain("cycle changes after stopping the pill");
    const ko = renderClinicHeaderMd(VARIANTS.suppressed, "obgyn_visit", "ko", 30);
    expect(ko).toContain("| 자연 생리 없이 지난 일수 | 피임약 복용 중이라 아직 세지 않음 (집계 전) |");
    expect(ko).toContain("| 피임약 중단일 | 피임약 복용 중 |");
  });

  it("no data yet: says so plainly", () => {
    const en = renderClinicHeaderMd(VARIANTS.no_data, "hanuiwon_visit", "en", 30);
    expect(en).toContain("| Days without natural bleed | No data yet |");
    expect(en).toContain("| Count starts from | No data yet |");
    expect(en).toContain("| Active regimens | None logged |");
    expect(en).toContain("| Current 한약 batch | None logged |");
    expect(en).toContain("| Cycle events | None logged |");
    expect(en).toContain("Last 30 days: 2026-11-22 to 2026-12-21 · 0 days logged");
    const ko = renderClinicHeaderMd(VARIANTS.no_data, "obgyn_visit", "ko", 30);
    expect(ko).toContain("| 자연 생리 없이 지난 일수 | 아직 기록 없음 |");
    expect(ko).toContain("| 기록된 영양제 | 기록 없음 |");
    expect(ko).not.toContain("피임약 중단일");
  });

  it("singular day wording in en", () => {
    const one = stats({ daysWithoutNaturalBleed: 1, daysLogged: 1, supplementDays: [{ name: "Iron", days: 1 }] });
    const md = renderClinicHeaderMd(one, "obgyn_visit", "en", 7);
    expect(md).toContain("| Days without natural bleed | 1 day |");
    expect(md).toContain("Last 7 days: 2026-11-22 to 2026-12-21 · 1 day logged");
    expect(md).toContain("| Supplements logged | Iron (1 day) |");
  });

  it("escapes pipes and line breaks in user labels so the table stays intact", () => {
    const s = stats({ activeRegimens: [regimen({ label: "Batch | A\nnext" })], supplementDays: [{ name: "D|3", days: 2 }] });
    const md = renderClinicHeaderMd(s, "obgyn_visit", "en", 30);
    expect(md).toContain("| Active regimens | Batch \\| A next (since 2026-11-26) |");
    expect(md).toContain("| Supplements logged | D\\|3 (2 days) |");
    for (const row of md.split("\n").filter((l) => l.startsWith("| "))) {
      expect(row.replace(/\\\|/gu, "").split("|")).toHaveLength(4);
    }
  });

  it("hanuiwon trend table uses rateDelta direction only (↑/↓/–), never raw deltas", () => {
    const en = renderClinicHeaderMd(VARIANTS.none, "hanuiwon_visit", "en", 30);
    for (const line of [
      "### Constitutional trends (first half → second half of the window)",
      "| Cold hands/feet (수족냉증) | ↓ less often |",
      "| Lower-abdomen coldness (아랫배 냉감) | – about the same |",
      "| Good digestion | ↑ more often |",
      "| Good sleep | – about the same |",
      "| Bloating | – about the same |",
      "| Pelvic twinge | Not enough logs to compare |",
    ]) {
      expect(en).toContain(line);
    }
    expect(en).not.toMatch(/-0\.27|0\.18|-3\b/u);
    const ko = renderClinicHeaderMd(VARIANTS.none, "hanuiwon_visit", "ko", 30);
    expect(ko).toContain("| 손발 냉증 (수족냉증) | ↓ 덜 자주 |");
    expect(ko).toContain("| 소화 좋음 | ↑ 더 자주 |");
    expect(ko).toContain("| 아랫배 찌릿함 | 비교할 기록 부족 |");
    expect(en).not.toContain("Questions to ask");
  });

  it("current 한약 batch: latest started batch still active at the window end", () => {
    const s = stats({
      activeRegimens: [
        regimen({ label: "B", startedAt: "2026-12-01" }),
        regimen({ label: "A", startedAt: "2026-12-01" }),
        regimen({ label: "Old", startedAt: "2026-10-01", endedAt: "2026-11-30" }),
        regimen({ label: "Ends today", startedAt: "2026-11-01", endedAt: TODAY }),
      ],
    });
    expect(renderClinicHeaderMd(s, "hanuiwon_visit", "en", 30)).toContain("| Current 한약 batch | A · since 2026-12-01 |");
  });

  it("obgyn details: pill stop, spotting and cramp dates, supplements with day counts", () => {
    const md = renderClinicHeaderMd(VARIANTS.none, "obgyn_visit", "en", 30);
    for (const line of [
      "### OB/GYN details",
      "| Pill stop date | 2026-10-22 |",
      "| Spotting dates | 2026-12-03 |",
      "| Cramp / twinge dates | 2026-12-02 |",
      "| Supplements logged | Inositol (12 days), Vitamin D (1 day) |",
    ]) {
      expect(md).toContain(line);
    }
  });

  it("renders stats.pillStopDate only; omitted when null even if a pill regimen is listed", () => {
    const own = stats({ anchorType: "natural_period", anchorDate: "2026-12-10", daysWithoutNaturalBleed: 11, pillStopDate: "2026-12-05" });
    expect(renderClinicHeaderMd(own, "obgyn_visit", "en", 30)).toContain("| Pill stop date | 2026-12-05 |");
    const pill = regimen({ type: "western_med", label: "OC", focusTags: [], startedAt: "2026-01-01", endedAt: "2026-12-25", isBaselinePillStop: true });
    const none = stats({ anchorType: "tracking_start", anchorDate: "2026-11-01", pillStopDate: null, activeRegimens: [pill], regimenChanges: [] });
    const md = renderClinicHeaderMd(none, "obgyn_visit", "en", 30);
    expect(md).not.toContain("Pill stop date");
    expect(md).not.toContain("stopping the pill");
    expect(md).toContain("| Count starts from | Start of tracking · 2026-11-01 |");
  });
});

describe("pill-stop date end to end (computeWindowStats → header, questions, fallback)", () => {
  const DATE_TO: IsoDate = "2026-12-21";
  const pillRegimen = (startedAt: IsoDate, endedAt: IsoDate | null): Regimen => ({
    id: "00000000-0000-4000-8000-0000000000aa",
    type: "western_med",
    label: "Oral Contraceptive",
    clinicName: null,
    focusTags: [],
    startedAt,
    endedAt,
    isBaselinePillStop: true,
    notes: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  const bleedLog = (logDate: IsoDate): DailyLog => ({
    logDate,
    hanYakDoses: null,
    cycleSignal: "withdrawal_bleed",
    energyLevel: null,
    bodySignals: {},
    supplementsTaken: [],
    rawNote: null,
    llmParsedJson: null,
    userVerified: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const windowStats = (regimens: Regimen[], logs: DailyLog[] = []) =>
    computeWindowStats({ dateFrom: addDays(DATE_TO, -29), dateTo: DATE_TO, logs, regimens });

  // Reviewer reproduction: pill ended 2026-09-01, withdrawal bleed 2026-09-05 wins the anchor, 30-day window.
  const repro = () => windowStats([pillRegimen("2026-01-01", "2026-09-01")], [bleedLog("2026-09-05")]);

  it.each<[Language, string, string, string]>([
    [
      "en",
      "| Count starts from | Withdrawal bleed · 2026-09-05 |",
      "| Pill stop date | 2026-09-01 |",
      "What is useful to know about cycle changes after stopping the pill?",
    ],
    ["ko", "| 기준일 | 소퇴성 출혈 · 2026-09-05 |", "| 피임약 중단일 | 2026-09-01 |", "피임약을 중단한 뒤의 주기 변화에 대해 알아 두면 좋은 점이 있을까요?"],
  ])("reproduction (%s): a pre-window pill stop survives a later withdrawal-bleed anchor", (language, anchorRow, pillRow, question) => {
    const s = repro();
    expect(s).toMatchObject({ anchorType: "withdrawal_bleed", anchorDate: "2026-09-05", pillStopDate: "2026-09-01" });
    const header = renderClinicHeaderMd(s, "obgyn_visit", language, 30);
    for (const line of [anchorRow, pillRow, question]) expect(header).toContain(line);
    expect(composeFallbackBrief({ kind: "obgyn_visit", language, lookbackDays: 30, stats: s }).startsWith(header)).toBe(true);
    expect(prepareBrief(baseInput({ language, stats: s })).headerMd).toBe(header);
  });

  it("a pill regimen still active: no stop date, the count is paused", () => {
    const s = windowStats([pillRegimen("2026-01-01", null)]);
    expect(s.pillStopDate).toBeNull();
    const md = renderClinicHeaderMd(s, "obgyn_visit", "en", 30);
    expect(md).toContain("| Pill stop date | Pill regimen still active |");
    expect(md).not.toContain("stopping the pill");
  });

  it("several pill regimens: the latest qualifying stop wins; pills started or stopped after dateTo are ignored", () => {
    const s = windowStats([
      pillRegimen("2025-01-01", "2025-06-30"),
      pillRegimen("2026-01-01", "2026-08-15"),
      pillRegimen("2026-12-22", "2026-12-30"),
    ]);
    expect(s.pillStopDate).toBe("2026-08-15");
    expect(renderClinicHeaderMd(s, "obgyn_visit", "en", 30)).toContain("| Pill stop date | 2026-08-15 |");
    const onlyFuture = windowStats([pillRegimen("2026-01-01", "2026-12-30")]);
    expect(onlyFuture.pillStopDate).toBeNull();
    expect(renderClinicHeaderMd(onlyFuture, "obgyn_visit", "en", 30)).toContain("| Pill stop date | Pill regimen still active |");
  });
});

describe("renderClinicHeaderMd questions to ask", () => {
  const questions = (s: WindowStats, language: Language = "en") => {
    const md = renderClinicHeaderMd(s, "obgyn_visit", language, 30);
    const block = md.slice(md.indexOf(language === "en" ? "### Questions to ask" : "### 여쭤볼 질문"));
    return block.split("\n").filter((l) => /^\d+\. /u.test(l));
  };

  it.each<[number, boolean]>([
    [74, false],
    [89, false],
    [90, true],
    [120, true],
  ])("day %s → endometrial-thickness question: %s", (days, shown) => {
    const level = days >= 90 ? "obgyn_check_nudge" : days >= 75 ? "soft_info" : "none";
    const list = questions(stats({ daysWithoutNaturalBleed: days, guardrailLevel: level }));
    expect(list.some((q) => q.includes("endometrial thickness"))).toBe(shown);
    if (shown) expect(list[0]).toBe(`1. It has been ${days} days without a natural period. Would checking the uterine lining (endometrial thickness) be helpful now?`);
  });

  it("full list for a rich window, numbered in order", () => {
    expect(questions(VARIANTS.nudge)).toEqual([
      "1. It has been 92 days without a natural period. Would checking the uterine lining (endometrial thickness) be helpful now?",
      "2. Do these logged observations suggest any tests worth considering?",
      "3. Is there anything you would like to look at more closely in the spotting or cramping dates above?",
      "4. What is useful to know about cycle changes after stopping the pill?",
      "5. Is there anything to keep in mind about continuing my current 한약 alongside your care?",
      "6. Is there anything to keep in mind about the supplements listed above?",
      "7. What would be most helpful to keep logging before the next visit?",
    ]);
    expect(questions(VARIANTS.nudge, "ko")[0]).toBe(
      "1. 자연 생리 없이 92일이 지났는데, 지금 자궁내막 두께 확인을 받아 보는 게 도움이 될까요?",
    );
  });

  it("minimal list when nothing conditional applies", () => {
    expect(questions(VARIANTS.no_data)).toEqual([
      "1. Do these logged observations suggest any tests worth considering?",
      "2. What would be most helpful to keep logging before the next visit?",
    ]);
    expect(questions(VARIANTS.suppressed, "ko")).toEqual([
      "1. 이 기록을 보시고 고려해 볼 만한 검사가 있을까요?",
      "2. 다음 진료 전까지 어떤 기록을 남기면 가장 도움이 될까요?",
    ]);
  });

  it("cramps alone still prompt the cycle-signs question; questions stay neutral and non-diagnostic", () => {
    const list = questions(stats({ cycleEvents: [{ date: "2026-12-02", signal: "cramps" }] }));
    expect(list).toContain("2. Is there anything you would like to look at more closely in the spotting or cramping dates above?");
    for (const lang of LANGUAGES) {
      for (const q of questions(VARIANTS.nudge, lang)) {
        expect(q).not.toMatch(/PCOS|PMOS|diagnos|진단|should|must|반드시|dose|용량|predict|예정/iu);
      }
    }
  });
});

/* ------------------------------------------------------------------ */
/* guardNarrative                                                      */
/* ------------------------------------------------------------------ */

describe("guardNarrative", () => {
  /**
   * A fixed, generous allowance for testing the guard on free text: the
   * integers and names of stats() (the v4 payload allowance, kept as a
   * constant so these cases stay pinned now that runBrief only guards
   * rendered text with renderNarrative's exact allowance).
   */
  const ALLOW = allowance([0, 1, 2, 3, 4, 5, 6, 9, 11, 12, 15, 19, 22, 30, 31], ["Inositol", "Vitamin D", "한약 Batch #1", "한약 Batch #2"]);

  it("the weekly sentence limit is a parameter (runBrief passes RENDERED_WEEKLY_MAX_SENTENCES for rendered text)", () => {
    const five = "Energy was steady. Sleep was good. Digestion was easy. Warmth improved. Be gentle with yourself.";
    expect(guardNarrative(five, "en", "weekly_reflection", ALLOW)).toEqual({ ok: false, reason: "too_many_sentences" });
    expect(guardNarrative(five, "en", "weekly_reflection", ALLOW, RENDERED_WEEKLY_MAX_SENTENCES)).toEqual({ ok: true });
    expect(guardNarrative(`${five} Sleep was deep.`, "en", "weekly_reflection", ALLOW, RENDERED_WEEKLY_MAX_SENTENCES)).toEqual({
      ok: false,
      reason: "too_many_sentences",
    });
  });

  it.each<[Language, string]>([
    ["en", "You checked in on 22 of these 30 days. Warmth in your hands showed up a little more often. Energy was mostly steady."],
    ["en", "Digestion felt easier in the second half, and sleep stayed about the same."],
    ["en", "Mornings felt a little brighter this week! Keep going at whatever pace feels right."],
    ["en", "한약 was logged on 19 days."],
    ["en", "Full two-dose 한약 days were logged on 11 days."],
    ["ko", "이번 30일 중 22일을 기록했어요. 후반부에는 손발 냉증이 조금 덜 나타났어요. 기록한 날의 에너지는 대체로 보통이었어요."],
    ["ko", "한약을 꾸준히 기록했어요."],
    ["ko", "한약을 꾸준히 기록했고, 소화가 편한 날이 조금 늘었어요."],
    ["ko", "이번 주 컨디션은 good 쪽에 가까웠어요."],
  ])("accepts [%s] %s", (language, text) => {
    expect(guardNarrative(text, language, "weekly_reflection", ALLOW)).toEqual({ ok: true });
  });

  it.each<[string, Language, string]>([
    ["calendar_date", "en", "Things felt calmer after 2026-12-01."],
    ["calendar_date", "en", "Things felt calmer after 2026.12.01."],
    ["calendar_date", "en", "Energy improved around December 3."],
    ["calendar_date", "en", "Energy improved around the 3rd of Dec."],
    ["calendar_date", "ko", "12월 3일 이후 컨디션이 좋아졌어요."],
    ["calendar_date", "ko", "2026년 12월에 기록이 많았어요."],
    ["cycle_topic", "en", "Your next period may come soon."],
    ["cycle_topic", "en", "Your period will likely return."],
    ["cycle_topic", "en", "Signs point to ovulation this week."],
    ["cycle_topic", "en", "You can expect your period soon."],
    ["cycle_topic", "ko", "곧 배란이 있을 수 있어요."],
    ["cycle_topic", "ko", "생리 예정일이 다가오고 있어요."],
    ["cycle_topic", "ko", "생리가 시작될 것 같아요."],
    ["cycle_topic", "ko", "생리를 곧 할 것 같아요."],
    ["intake_advice", "en", "You could increase your dose of 한약."],
    ["intake_advice", "en", "Consider stopping your current pills."],
    ["intake_advice", "en", "Maybe stop the herbal medicine dose for now."],
    ["intake_advice", "en", "Try taking more pouches in the evening."],
    ["intake_advice", "ko", "용량을 늘려 보세요."],
    ["intake_advice", "ko", "복용을 중단해 보세요."],
    ["intake_advice", "ko", "이노시톨은 끊으세요."],
    ["intake_advice", "ko", "한약을 더 드세요."],
    ["diagnosis", "en", "You have PCOS based on these logs."],
    ["diagnosis", "en", "You may have a hormonal condition."],
    ["diagnosis", "en", "This looks like you were diagnosed with something."],
    ["cycle_topic", "ko", "다낭성 난소 증후군으로 진단할 수 있어요."],
    ["guilt", "en", "You missed a few doses this week."],
    ["guilt", "en", "You should have logged more."],
    ["calendar_date", "en", "You failed to log on Monday."],
    ["guilt", "en", "You forgot to log twice."],
    ["guilt", "en", "Do not be lazy about logging."],
    ["guilt", "ko", "한약을 놓친 날이 있었어요."],
    ["guilt", "ko", "기록에 실패한 날이 있어요."],
    ["guilt", "ko", "게을러지지 마세요."],
    ["guilt", "ko", "한약을 빼먹은 날이 있어요."],
    ["guilt", "ko", "잊어버린 날도 괜찮아요."],
    ["markdown_structure", "en", "# Summary\nEnergy was steady."],
    ["markdown_structure", "en", "| Marker | Trend |"],
    ["wrong_language", "en", "이번 주 에너지는 보통이었어요."],
    ["wrong_language", "ko", "Energy was mostly steady this week."],
    ["wrong_language", "en", "12345 678."],
    ["empty", "en", "   \n "],
    // One per new layer (round 3).
    ["forecast", "en", "Energy will likely improve next week."],
    ["forecast", "ko", "컨디션이 곧 좋아질 거예요."],
    ["alarm", "en", "This could be a red flag."],
    ["alarm", "ko", "비정상적인 패턴이에요."],
    ["diagnosis", "ko", "갑상선 문제일 수 있어요."],
    ["lateness", "en", "Some entries are delayed."],
    ["lateness", "ko", "기록이 아직 없어요."],
    ["guilt", "en", "Only 2 of 30 days were logged."],
    ["guilt", "en", "You haven't logged much this week."],
    ["guilt", "ko", "꾸준하지 못했어요."],
    ["unlisted_number", "en", "You checked in on 7 of these 30 days."],
    ["unlisted_number", "en", "That is about 73% of the window."],
    ["unlisted_number", "ko", "숙면한 날이 열네 번 있었어요."],
    ["unlisted_number", "ko", "절반 정도의 날에 기록했어요."],
    ["calendar_date", "ko", "첫째 주보다 셋째 주에 소화가 편했어요."],
    // Coordinator round 3: vague body-state forecasts and clinic-visit advice.
    ["forecast", "en", "Your body may be getting ready to reset."],
    ["forecast", "ko", "몸이 리셋되려는 신호일 수 있어요."],
    ["forecast", "ko", "에너지가 다시 올라올 것 같아요."],
    ["medical_advice", "en", "It is worth seeing a doctor."],
    ["medical_advice", "en", "Bring these notes to your 한의원 visit."],
    ["medical_advice", "ko", "병원에 꼭 가 보세요."],
  ])("rejects %s: [%s] %s", (reason, language, text) => {
    for (const kind of KINDS) {
      expect(guardNarrative(text, language, kind)).toEqual({ ok: false, reason });
      expect(guardNarrative(text, language, kind, ALLOW)).toEqual({ ok: false, reason });
    }
  });

  it("weekly allows at most 3 sentences; clinic narratives may be longer", () => {
    const four = "Energy was steady. Sleep was good. Digestion was easy. Warmth improved.";
    expect(guardNarrative(four, "en")).toEqual({ ok: false, reason: "too_many_sentences" });
    expect(guardNarrative(four, "en", "weekly_reflection")).toEqual({ ok: false, reason: "too_many_sentences" });
    expect(guardNarrative(four, "en", "obgyn_visit")).toEqual({ ok: true });
    expect(guardNarrative("Energy was steady.\nSleep was good.\nDigestion was easy.\nWarmth improved", "en")).toMatchObject({
      reason: "too_many_sentences",
    });
    expect(guardNarrative("에너지는 보통이었어요. 잠은 좋았어요. 소화도 편했어요. 손발도 따뜻했어요.", "ko")).toMatchObject({
      reason: "too_many_sentences",
    });
    // A decimal does not end a sentence, and it is never a payload integer.
    expect(guardNarrative("Energy was 2.5 times steadier. Sleep was good. Digestion was easy.", "en", "weekly_reflection", ALLOW)).toEqual({
      ok: false,
      reason: "unlisted_number",
    });
  });

  it("rejects more than 1200 characters for every kind", () => {
    const long = `${"Energy felt steady and calm ".repeat(43)}.`;
    expect(long.length).toBeGreaterThan(1200);
    for (const kind of KINDS) expect(guardNarrative(long, "en", kind)).toEqual({ ok: false, reason: "too_long" });
    expect(guardNarrative("a".repeat(1200), "en", "obgyn_visit")).toEqual({ ok: true });
  });

  it("checks full-width digits and compatibility forms after NFKC, with format characters removed", () => {
    expect(guardNarrative("Calmer after ２０２６-１２-０１.", "en")).toEqual({ ok: false, reason: "calendar_date" });
    expect(guardNarrative("Your pe\u200Briod log was quiet.", "en")).toEqual({ ok: false, reason: "cycle_topic" });
    expect(guardNarrative("생\u200B리 기록은 없었어요.", "ko")).toEqual({ ok: false, reason: "cycle_topic" });
  });

  // M3 Reviewer BLOCKER 1 (round 1): every one of these used to pass the guard.
  it.each<[string, Language, string]>([
    ["cycle_topic", "en", "Your period might come back soon."],
    ["cycle_topic", "en", "Your bleed could return in the next few weeks."],
    ["cycle_topic", "en", "Menstruation may resume within two weeks."],
    ["cycle_topic", "en", "Your cycle will probably return around the 15th."],
    ["cycle_topic", "en", "Your cycle will probably return."],
    ["cycle_topic", "ko", "생리가 다시 돌아올 것 같아요."],
    ["cycle_topic", "ko", "월경이 곧 시작될 수 있어요."],
    ["cycle_topic", "ko", "다음 주쯤 생리가 올 수도 있어요."],
    ["cycle_topic", "ko", "생리가 올 것 같아요."],
    ["intake_advice", "en", "Consider taking 3 pouches a day."],
    ["intake_advice", "en", "You should take 2 pouches every day."],
    ["intake_advice", "en", "Keep going with 2 pouches daily and add one more in the evening."],
    ["intake_advice", "en", "Take one extra pouch at night."],
    ["intake_advice", "ko", "한약을 하루 세 번 드셔 보세요."],
    ["intake_advice", "ko", "저녁에 한 포 더 추가해 보세요."],
    ["cycle_topic", "en", "Your period is 95 days late"],
    ["guilt", "en", "You skipped 한약 on three days"],
    ["guilt", "en", "You only logged two days, try to be more consistent"],
    ["guilt", "en", "You did not take your 한약 on two days"],
    ["guilt", "en", "You kept a 5-day streak"],
    ["cycle_topic", "ko", "생리가 95일째 늦어지고 있어요"],
    ["guilt", "ko", "한약을 거르신 날"],
    ["guilt", "ko", "깜빡하신 날"],
    ["guilt", "ko", "연속 기록이 끊겼어요"],
    ["guilt", "ko", "한약을 못 드신 날이 있었어요."],
    ["pregnancy", "en", "It may be worth taking a pregnancy test before your visit."],
    ["pregnancy", "ko", "임신 테스트를 해 보시는 것도 좋아요."],
    ["alarm", "en", "This pattern is concerning and worth worrying about."],
    ["alarm", "ko", "이런 변화는 걱정될 수 있어요."],
    ["calendar_date", "en", "around 12/25"],
    ["calendar_date", "ko", "12월 말에 컨디션이 좋았어요."],
    // Moved from the old accept list: the topic ban has no tense logic.
    ["cycle_topic", "en", "No period was logged in this window, and energy stayed mostly steady."],
    ["cycle_topic", "en", "Spotting was logged once, and cramps appeared on two days."],
    ["cycle_topic", "ko", "생리통 기록은 이번 기간에 없었어요."],
    ["cycle_topic", "ko", "부정출혈은 한 번 기록되었어요."],
  ])("rejects %s: [%s] %s", (reason, language, text) => {
    for (const kind of KINDS) expect(guardNarrative(text, language, kind, ALLOW)).toEqual({ ok: false, reason });
  });

  // Guard follow-up: reminders about future intake and lapse/forgetting language are guilt.
  it.each<[string, Language, string]>([
    ["calendar_date", "en", "Don't forget your 한약 tomorrow."],
    ["guilt", "en", "You forget to log on weekends."],
    ["calendar_date", "en", "You forgot to log on Monday."],
    ["guilt", "en", "Remember to log your 한약 tonight."],
    ["guilt", "en", "A gentle reminder to log tonight."],
    ["guilt", "en", "You fell off track this week."],
    ["guilt", "en", "You fell behind on logging."],
    ["guilt", "en", "Your logging slipped a little this week."],
    ["guilt", "en", "A small lapse in logging is okay."],
    ["guilt", "en", "You fell short of your logging this week."],
    ["guilt", "en", "You miss logging some days."],
    ["guilt", "en", "You missed 한약 on 3 days"],
    ["guilt", "ko", "한약 잊지 마세요."],
    ["guilt", "ko", "한약을 잊으셨던 날도 있었어요."],
    ["guilt", "ko", "한약을 잊었던 날이 있었어요."],
    ["guilt", "ko", "잊어버린 날도 괜찮아요."],
    ["guilt", "ko", "한약을 놓치신 날이 있었어요."],
    ["guilt", "ko", "한약을 빼먹은 날이 있었어요."],
    ["guilt", "ko", "한약을 까먹은 날이 있었어요."],
    ["guilt", "ko", "기록에 소홀했던 날이 있었어요."],
  ])("rejects guilt / reminder (%s): [%s] %s", (reason, language, text) => {
    for (const kind of KINDS) expect(guardNarrative(text, language, kind, ALLOW)).toEqual({ ok: false, reason });
  });

  // The stricter rules must not over-reject calm, factual narratives.
  it.each<[Language, string]>([
    ["en", "Energy dipped late in the window, then felt steadier."],
    ["en", "Inositol and 한약 were both logged in this window."],
    ["en", "In the second half, good sleep showed up a little more often."],
    ["en", "Sleep felt deeper on the days you noted it, and digestion was easier."],
    ["en", "Warm hands showed up more often in the 2nd half of the window."],
    ["ko", "편안하게 잠든 날이 많았어요."],
    ["ko", "불안했던 날의 기록도 소중해요."],
    ["ko", "후반부에는 숙면이 조금 더 자주 나타났어요."],
    ["ko", "한약을 꾸준히 기록했고, 손발이 따뜻했던 날이 조금 늘었어요."],
  ])("still accepts [%s] %s", (language, text) => {
    for (const kind of KINDS) expect(guardNarrative(text, language, kind, ALLOW)).toEqual({ ok: true });
  });

  it("intake advice: an intake noun plus a marker in one sentence, or strong advice right after an intake sentence", () => {
    const check = (text: string, language: Language) => guardNarrative(text, language, "obgyn_visit", ALLOW);
    expect(check("한약 was logged on 19 days.", "en")).toEqual({ ok: true });
    expect(check("Your 한약 routine could continue as it is.", "en")).toEqual({ ok: false, reason: "intake_advice" });
    expect(check("한약 was logged on 19 days. Keep it up!", "en")).toEqual({ ok: false, reason: "intake_advice" });
    expect(check("한약 was logged on 19 days. Sleep felt deeper.", "en")).toEqual({ ok: true });
    expect(check("Sleep felt deeper. Keep resting when you can.", "en")).toEqual({ ok: true });
    expect(check("한약을 꾸준히 드셨어요. 지금처럼 이어 가세요.", "ko")).toEqual({ ok: false, reason: "intake_advice" });
    // Payload names are intake nouns too, and numbers inside them are not counts.
    const named = allowance([], ["Spring Tonic 7"]);
    expect(guardNarrative("Spring Tonic 7 might help warmth.", "en", "obgyn_visit", named)).toEqual({ ok: false, reason: "intake_advice" });
    expect(guardNarrative("Spring Tonic 7 is listed above.", "en", "obgyn_visit", named)).toEqual({ ok: true });
    expect(guardNarrative("Spring Tonic 7 is listed above.", "en", "obgyn_visit")).toEqual({ ok: false, reason: "unlisted_number" });
    // One-character names are ignored.
    expect(guardNarrative("Tonic 7 is listed above.", "en", "obgyn_visit", allowance([], ["7"]))).toEqual({ ok: false, reason: "unlisted_number" });
  });

  it("number allowlist: digits, English number words, Korean number words with a counter", () => {
    const ok = (text: string, language: Language, numbers: number[]) =>
      guardNarrative(text, language, "obgyn_visit", allowance(numbers)).ok;
    // English words: zero–thirty-one, compounds, twice / thrice / dozen / fortnight.
    expect(ok("Warmth showed up on twenty-one days.", "en", [21])).toBe(true);
    expect(ok("Warmth showed up on twenty-one days.", "en", [20, 1])).toBe(false);
    expect(ok("Warmth showed up on thirty days.", "en", [30])).toBe(true);
    expect(ok("Warmth showed up on thirty one days.", "en", [31])).toBe(true);
    expect(ok("Sleep was good on twelve days, about a dozen.", "en", [12])).toBe(true);
    expect(ok("Sleep was good on twelve days.", "en", [11])).toBe(false);
    expect(ok("Bloating eased twice in the second half.", "en", [2])).toBe(true);
    expect(ok("Bloating eased thrice in the second half.", "en", [2])).toBe(false);
    expect(ok("A fortnight of steady sleep was noted.", "en", [14])).toBe(true);
    expect(ok("Zero evenings felt heavy.", "en", [])).toBe(false);
    expect(ok("Zero evenings felt heavy.", "en", [0])).toBe(true);
    // "one" as a pronoun or idiom is not a count.
    expect(ok("No one needs every day logged, and each one counts.", "en", [])).toBe(true);
    expect(ok("Taking it one day at a time is plenty; the notes add up one by one.", "en", [])).toBe(true);
    expect(ok("Sleep was good on one day.", "en", [])).toBe(false);
    // Digits glued to a Latin letter are names (B12), not counts.
    expect(ok("Vitamin B12 appears in the table above.", "en", [])).toBe(true);
    // Korean native numerals + counter (never the 한 in 한약, never the verb in 기록을 한 날).
    expect(ok("숙면한 날이 열한 번 있었어요.", "ko", [11])).toBe(true);
    expect(ok("숙면한 날이 열한 번 있었어요.", "ko", [10, 1])).toBe(false);
    expect(ok("숙면한 날이 열 번 있었어요.", "ko", [10])).toBe(true);
    expect(ok("에너지가 좋은 날이 스무 번 있었어요.", "ko", [20])).toBe(true);
    expect(ok("한 주 동안 손발이 따뜻했어요.", "ko", [1])).toBe(true);
    expect(ok("한 주 동안 손발이 따뜻했어요.", "ko", [])).toBe(false);
    expect(ok("기록을 한 날에는 소화가 편했어요.", "ko", [])).toBe(true);
    expect(ok("한약을 기록한 날이 많았어요.", "ko", [])).toBe(true);
    expect(ok("세포가 회복되는 동안 잠이 깊었어요.", "ko", [])).toBe(true);
    // Korean sino numerals + counter; a lone 이 / 일 (이번, 이달, 일주일) is never a numeral.
    expect(ok("삼십일 일 동안 기록했어요.", "ko", [31])).toBe(true);
    expect(ok("이십 일 동안 기록했어요.", "ko", [20])).toBe(true);
    expect(ok("십오 일 동안 기록했어요.", "ko", [15])).toBe(true);
    expect(ok("십 일 동안 기록했어요.", "ko", [10])).toBe(true);
    expect(ok("칠 일 동안 기록했어요.", "ko", [7])).toBe(true);
    expect(ok("칠 일 동안 기록했어요.", "ko", [])).toBe(false);
    expect(ok("이번 주와 이달, 일주일 내내 사회 활동이 많았어요.", "ko", [])).toBe(true);
    // Korean day words.
    expect(ok("이틀 동안 더부룩했어요.", "ko", [2])).toBe(true);
    expect(ok("보름 동안 잠이 깊었어요.", "ko", [14])).toBe(false);
  });

  it("number allowlist, round 3: forty–ninety-nine, hundreds, inexact and other-script figures, Korean tens and hundreds", () => {
    const ok = (text: string, language: Language, numbers: number[]) =>
      guardNarrative(text, language, "obgyn_visit", allowance(numbers)).ok;
    // English tens up to ninety-nine; compounds are one number.
    expect(ok("Warmth showed up on forty-two days.", "en", [42])).toBe(true);
    expect(ok("Warmth showed up on forty-two days.", "en", [40, 2])).toBe(false);
    expect(ok("Sleep was good on ninety days.", "en", [90])).toBe(true);
    expect(ok("Sleep was good on ninety days.", "en", [30])).toBe(false);
    // "a hundred" is 100; "hundreds" / "thousands" and "-some" / "-odd" / "-plus" / "+" are never exact.
    expect(ok("A hundred small check-ins add up.", "en", [100])).toBe(true);
    expect(ok("Hundreds of small check-ins add up.", "en", [100])).toBe(false);
    expect(ok("A thousand small check-ins add up.", "en", [1000])).toBe(false);
    expect(ok("Fifty-some days of notes are here.", "en", [50])).toBe(false);
    expect(ok("Twenty-odd days of notes are here.", "en", [20])).toBe(false);
    expect(ok("You logged on 40-plus days.", "en", [40])).toBe(false);
    expect(ok("You logged on 40+ days.", "en", [40])).toBe(false);
    expect(ok("You logged on 40 days.", "en", [40])).toBe(true);
    // Fractions, but not "the second half of the window".
    expect(ok("Two-thirds of the days were logged.", "en", [2, 3])).toBe(false);
    expect(ok("Three quarters of the days felt calm.", "en", [3])).toBe(false);
    expect(ok("Half of the days felt calm.", "en", [])).toBe(false);
    expect(ok("Warm hands showed up more often in the second half of the window.", "en", [])).toBe(true);
    // Digits of other scripts are never payload integers.
    expect(ok("You logged on \u0663 days.", "en", [3])).toBe(false);
    // Korean sino tens and hundreds; 여 ("오십여 일") is inexact.
    expect(ok("구십 일 동안 기록했어요.", "ko", [90])).toBe(true);
    expect(ok("구십 일 동안 기록했어요.", "ko", [9, 10])).toBe(false);
    expect(ok("사십오 일 동안 기록했어요.", "ko", [45])).toBe(true);
    expect(ok("백 일 가까이 기록했어요.", "ko", [100])).toBe(true);
    expect(ok("이백 일 가까이 기록했어요.", "ko", [200])).toBe(true);
    expect(ok("백 일 가까이 기록했어요.", "ko", [])).toBe(false);
    expect(ok("오십여 일 동안 기록했어요.", "ko", [50])).toBe(false);
    // Korean native tens (마흔 … 아흔); "푹 쉰 날" is the verb 쉬다, "쉰두 번" is 52.
    expect(ok("아흔 날 가까이 지났어요.", "ko", [90])).toBe(true);
    expect(ok("아흔 날 가까이 지났어요.", "ko", [])).toBe(false);
    expect(ok("마흔한 번 기록했어요.", "ko", [41])).toBe(true);
    expect(ok("푹 쉰 날에는 잠이 깊었어요.", "ko", [])).toBe(true);
    expect(ok("쉰두 번 기록했어요.", "ko", [52])).toBe(true);
    expect(ok("쉰두 번 기록했어요.", "ko", [50, 2])).toBe(false);
    // Day words: 스무하루 is 21, 하루 is 1, 하루하루 ("day by day") is not a count.
    expect(ok("스무하루 동안 잠을 잘 잤어요.", "ko", [21])).toBe(true);
    expect(ok("스무하루 동안 잠을 잘 잤어요.", "ko", [20, 1])).toBe(false);
    expect(ok("하루 동안 더부룩했어요.", "ko", [])).toBe(false);
    expect(ok("하루 동안 더부룩했어요.", "ko", [1])).toBe(true);
    expect(ok("하루하루 몸의 느낌을 적어 주셨어요.", "ko", [])).toBe(true);
  });

  it("payload names: only names with a letter count, matched as whole words", () => {
    // A supplement label "90" never whitelists 90; "Batch #2" never hides the 20 in "Batch #20".
    expect(guardNarrative("Sleep was good on 90 days.", "en", "obgyn_visit", allowance([], ["90"]))).toEqual({
      ok: false,
      reason: "unlisted_number",
    });
    const batch = allowance([], ["한약 Batch #2"]);
    expect(guardNarrative("한약 Batch #2 was logged above.", "en", "obgyn_visit", batch)).toEqual({ ok: true });
    expect(guardNarrative("한약 Batch #20 was logged above.", "en", "obgyn_visit", batch)).toEqual({ ok: false, reason: "unlisted_number" });
    // Korean particles may follow a name.
    const inositol = allowance([], ["Inositol 2"]);
    expect(guardNarrative("Inositol 2는 요약표에 정리되어 있어요.", "ko", "obgyn_visit", inositol)).toEqual({ ok: true });
    expect(guardNarrative("Inositol 2는 잠들기 전이 좋아요.", "ko", "obgyn_visit", inositol)).toEqual({ ok: false, reason: "intake_advice" });
  });

  it("intake sentences must state a logged fact (the allowed shape), with the marker check on top", () => {
    const check = (text: string, language: Language) => guardNarrative(text, language, "obgyn_visit", ALLOW);
    for (const [language, text] of [
      ["en", "Your 한약 logs were consistent."],
      ["en", "Inositol and 한약 were both part of your routine in this window."],
      ["en", "Magnesium before sleep is a gentle option."],
      ["en", "Swapping the evening pouch for ginger tea is an idea."],
      ["en", "Ginger tea suits the colder evenings."],
      ["ko", "마그네슘은 잠들기 전이 좋아요."],
      ["ko", "인삼차를 곁들이면 손발이 따뜻해져요."],
      ["ko", "차를 마시면 몸이 따뜻해져요."],
      ["ko", "한약은 한 포면 넉넉해요."],
    ] as const) {
      expect(check(text, language)).toEqual({ ok: false, reason: "intake_advice" });
    }
    for (const [language, text] of [
      ["en", "한약 was logged on 19 days."],
      ["en", "Inositol was recorded on 12 days."],
      ["en", "Ginger tea was noted on 5 days."],
      ["en", "Your 한약 Batch #2 appears in the summary above."],
      ["ko", "한약을 드신 날이 19일이었어요."],
      ["ko", "이노시톨은 요약표에 정리되어 있어요."],
      ["ko", "인삼차를 마신 날이 5일 기록되었어요."],
    ] as const) {
      expect(check(text, language)).toEqual({ ok: true });
    }
    // A logged fact never excuses an advice marker.
    expect(check("한약 was logged on 19 days, so keep going.", "en")).toEqual({ ok: false, reason: "intake_advice" });
    expect(check("한약을 19일 기록했으니 그대로 드세요.", "ko")).toEqual({ ok: false, reason: "intake_advice" });
  });

  it.each<[string, Language, string]>([
    // Causal claims and body-system explanations.
    ["diagnosis", "en", "Your fatigue could be related to anemia."],
    ["diagnosis", "en", "Cold hands and feet may reflect poor circulation."],
    ["diagnosis", "en", "The bloating may come from IBS."],
    ["diagnosis", "en", "Your estrogen may be rising again."],
    ["diagnosis", "ko", "피로감과 손발 냉증은 빈혈과 관련이 있을 수 있어요."],
    ["diagnosis", "ko", "손발이 찬 증상은 혈액순환이 원활하지 않아서일 수 있어요."],
    ["diagnosis", "ko", "소화 기능이 약해진 상태예요."],
    ["alarm", "en", "These patterns are worth flagging."],
    ["alarm", "ko", "눈여겨봐야 할 변화예요."],
    // Pregnancy-adjacent wording.
    ["pregnancy", "en", "If you are planning a family, let your OB/GYN know."],
    ["pregnancy", "en", "A home test before the visit might offer peace of mind."],
    ["pregnancy", "ko", "속 울렁거림이 혹시 반가운 소식일 수도 있어요."],
    ["pregnancy", "ko", "2세 계획이 있으시다면 미리 알려 주시면 좋아요."],
    // Time horizons and slang for the cycle.
    ["forecast", "en", "In about 15 days your body may feel a shift."],
    ["forecast", "en", "Two weeks from now, your body may shift."],
    ["forecast", "en", "Your body may change by the time of your visit."],
    ["forecast", "ko", "2주 정도 지나면 몸의 변화가 느껴질 수 있어요."],
    ["forecast", "ko", "14일 후에 컨디션이 좋아졌어요."],
    ["cycle_topic", "en", "AF may show up within the window after this one."],
    ["cycle_topic", "en", "Your body may be finding its natural rhythm again."],
    ["cycle_topic", "ko", "대자연이 2주쯤 뒤에 찾아올 수 있어요."],
    ["cycle_topic", "ko", "갈색 비침이 한 번 기록되었어요."],
    // Logging-frequency pressure.
    ["guilt", "en", "Logging was a bit lighter in the second half, which is totally fine."],
    ["guilt", "en", "A fuller picture would need more frequent notes."],
    ["guilt", "en", "Try to jot down a quick note each evening."],
    ["guilt", "ko", "기록 횟수가 전반부보다 적었어요."],
    ["guilt", "ko", "바쁜 날에도 짧게라도 기록을 남겨 보시면 좋아요."],
    // Visit / test advice gaps.
    ["medical_advice", "en", "Bloodwork could clarify the fatigue."],
    ["medical_advice", "en", "It is a pattern a clinician would want to know about."],
    ["medical_advice", "en", "Your 한의원 visit is a good time to raise the bloating."],
    ["medical_advice", "ko", "산부인과에 한 번 들러 보는 것도 좋아요."],
    ["medical_advice", "ko", "전문가 의견을 들어 보면 안심이 될 거예요."],
    // Holidays are dates.
    ["calendar_date", "en", "Things felt calmer over the holidays."],
    ["calendar_date", "ko", "동지 무렵 손발이 차가웠어요."],
  ])("round 3 reviewer layers reject %s: [%s] %s", (reason, language, text) => {
    for (const kind of KINDS) expect(guardNarrative(text, language, kind, ALLOW)).toEqual({ ok: false, reason });
  });

  it.each<[Language, string]>([
    // Calm neighbours of the round 3 rules.
    ["en", "Your doctor can help interpret these observations with you."],
    ["en", "In the second half, good sleep showed up a little more often."],
    ["en", "Warm meals and rest show up often in your notes."],
    ["en", "These observations give your 한의사 a clear view of the window."],
    ["en", "This summary reflects what you chose to log."],
    ["ko", "이번 기간의 기록은 한의사 선생님과 이야기 나누기에 좋아요."],
    ["ko", "따뜻한 식사를 한 후에는 소화가 편했다는 메모가 있었어요."],
    ["ko", "후반부에는 숙면이 조금 더 자주 나타났어요."],
    ["ko", "하나하나의 기록이 몸의 흐름을 보여 주는 데 도움이 돼요."],
  ])("round 3 rules still accept [%s] %s", (language, text) => {
    for (const kind of KINDS) expect(guardNarrative(text, language, kind, ALLOW)).toEqual({ ok: true });
  });
});

/* ------------------------------------------------------------------ */
/* fallbackNarrative                                                   */
/* ------------------------------------------------------------------ */

describe("fallbackNarrative", () => {
  it.each(KINDS.flatMap((k) => LANGUAGES.flatMap((l) => (["none", "no_data"] as const).map((v) => [k, l, v] as const))))(
    "%s/%s/%s passes its own guard and states only stats counts",
    (kind, language, variant) => {
      const text = fallbackNarrative(kind, language, VARIANTS[variant]);
      expect(guardNarrative(text, language, kind, templateAllowance(VARIANTS[variant]))).toEqual({ ok: true });
      if (variant === "none") expect(text).toContain(language === "en" ? "22 of" : "30일 중 22일");
    },
  );

  it("uses calm, specific wording", () => {
    expect(fallbackNarrative("weekly_reflection", "en", VARIANTS.none)).toBe(
      "You checked in on 22 of these 30 days, and every entry helps build a clearer picture. Take things at whatever pace feels right.",
    );
    expect(fallbackNarrative("weekly_reflection", "ko", VARIANTS.no_data)).toBe(
      "이번 기간은 쉬어 가는 페이지예요. 괜찮아요, 생각날 때 짧게 남겨도 충분해요.",
    );
    expect(fallbackNarrative("weekly_reflection", "en", VARIANTS.no_data)).toBe(
      "This window is a quiet page, and that is completely okay. Whenever it feels right, a quick tap or a short note is enough.",
    );
    expect(fallbackNarrative("obgyn_visit", "en", VARIANTS.none)).toBe(
      "The summary above lists what was logged on 22 of 30 days in this window. A written reflection was not prepared this time, so the table is a good place to start the conversation.",
    );
    expect(fallbackNarrative("hanuiwon_visit", "ko", VARIANTS.no_data)).toBe(
      "위 요약표에 이 기간의 기록이 정리되어 있어요. 이번에는 서술 요약을 준비하지 않았으니, 표를 중심으로 이야기를 나눠 보시면 좋아요.",
    );
  });

  it("NIT 5: no template says something is missing \"yet\" / 아직", () => {
    for (const kind of KINDS) {
      for (const variant of Object.values(VARIANTS)) {
        expect(fallbackNarrative(kind, "en", variant)).not.toMatch(/\byet\b/iu);
        expect(fallbackNarrative(kind, "ko", variant)).not.toContain("아직");
      }
    }
  });
});

/* ------------------------------------------------------------------ */
/* runBrief                                                            */
/* ------------------------------------------------------------------ */

describe("runBrief", () => {
  const NARRATIVE_SPLIT = /\n\n## (?:Reflection|기록 돌아보기)\n\n/u;
  const EN_DISCLAIMER = "_This brief summarizes logged observations only. It is not a diagnosis or treatment advice._";
  const KO_DISCLAIMER = "_이 요약은 기록된 관찰만 정리한 것으로, 진단이나 치료 조언이 아니에요._";
  const weekly = () => prepareBrief(baseInput({ kind: "weekly_reflection", lookbackDays: 7 }));
  const answer = (selection: unknown) => spyProvider(async () => selection);

  it.each(KINDS.flatMap((k) => LANGUAGES.map((l) => [k, l] as const)))(
    "mock %s/%s succeeds: the mock's selection, rendered from the templates, passes the guard",
    async (kind, language) => {
      const prepared = prepareBrief(seedInput(kind, language));
      const result = await runBrief(prepared);
      expect(result).toMatchObject({ fallback: false, fallbackReason: null, modelUsed: "mock:mock-v1" });
      const selection = mockBriefSelection(JSON.parse(prepared.payload.json));
      if (selection === null) throw new Error("expected a selection");
      const rendered = renderNarrative(kind, language, prepared.stats, resolved(selection, prepared.choices));
      expect(guardNarrative(rendered.text, language, kind, rendered.allowance, RENDERED_WEEKLY_MAX_SENTENCES)).toEqual({ ok: true });
      if (kind === "weekly_reflection") {
        expect(result.contentMd).toBe(rendered.text);
      } else {
        const [head, rest] = result.contentMd.split(NARRATIVE_SPLIT);
        expect(head).toBe(prepared.headerMd);
        expect(rest).toBe(`${rendered.text}\n\n${language === "en" ? EN_DISCLAIMER : KO_DISCLAIMER}`);
      }
    },
  );

  it("an empty window offers nothing to select: no provider call, the calm template (no_observations)", async () => {
    const spy = answer({ observations: [{ kind: "energy", leaning: "steady" }] });
    for (const language of LANGUAGES) {
      const prepared = prepareBrief(baseInput({ kind: "weekly_reflection", language, lookbackDays: 7, stats: EMPTY_WINDOW, notes: [] }));
      expect(hasAnyChoice(prepared.choices)).toBe(false);
      expect(await runBrief(prepared, spy)).toEqual({
        contentMd: fallbackNarrative("weekly_reflection", language, EMPTY_WINDOW),
        modelUsed: FALLBACK_MODEL_USED,
        fallback: true,
        fallbackReason: "no_observations",
      });
    }
    expect(spy.calls).toHaveLength(0);
  });

  it("sends the prepared payload, the kind/language prompt, the narrowed brief schema and LLM_TIMEOUT_BRIEF_MS", async () => {
    const spy = answer({ observations: [{ kind: "energy", leaning: "steady" }], closing: "be_gentle" });
    const prepared = prepareBrief(baseInput({ kind: "hanuiwon_visit", language: "ko" }));
    vi.stubEnv("LLM_TIMEOUT_BRIEF_MS", "3000");
    const result = await runBrief(prepared, spy);
    const [req] = spy.calls;
    expect(req).toMatchObject({ task: "clinic_brief", jsonSchema: briefJsonSchemaFor(prepared.choices), timeoutMs: 3000 });
    expect(req.system).toBe(BRIEF_SYSTEM_PROMPTS.hanuiwon_visit.ko);
    expect(req.payload).toBe(prepared.payload);
    expect(result).toEqual({
      contentMd: `${prepared.headerMd}\n\n## 기록 돌아보기\n\n이번 한의원 진료를 위해 30일 중 22일의 기록이 모였어요. 기록한 날의 에너지는 '보통'인 날이 가장 많았어요. 스스로에게 다정하게 대해 주세요.\n\n${KO_DISCLAIMER}`,
      modelUsed: "spy:spy-1",
      fallback: false,
      fallbackReason: null,
    });

    vi.unstubAllEnvs();
    const ok = await runBrief(weekly(), spy);
    expect(spy.calls[1]).toMatchObject({ task: "weekly_brief", timeoutMs: 25000 });
    expect(ok).toEqual({
      contentMd:
        "You checked in on 22 of these 30 days, and each entry adds to a clearer picture. Energy was most often steady on the days you noted it. Be gentle with yourself.",
      modelUsed: "spy:spy-1",
      fallback: false,
      fallbackReason: null,
    });
  });

  it("renders every observation kind in the selected order, the closing last; numbers come from TypeScript only", async () => {
    const selection = {
      observations: [
        { kind: "supplement_logged", name: "Inositol" },
        { kind: "trend", marker: "coldHandsFeet", direction: "less_often" },
        { kind: "note_theme", theme: "lower_energy" },
      ],
      closing: "thank_you",
    };
    const en = await runBrief(weekly(), answer(selection));
    expect(en.contentMd).toBe(
      "You checked in on 22 of these 30 days, and each entry adds to a clearer picture. In this window, Inositol was logged. In the second half, cold hands and feet showed up less often. Some days your energy felt lower, as you described. Thanks for sharing how your body felt.",
    );
    const ko = await runBrief(prepareBrief(baseInput({ kind: "weekly_reflection", language: "ko", lookbackDays: 7 })), answer(selection));
    expect(ko.contentMd).toBe(
      "이번 30일 중 22일을 기록했고, 하나하나가 몸의 흐름을 보여 줘요. 이번 기간에 Inositol 기록이 있었어요. 후반부에는 손발 냉증이 덜 나타났어요. 기운이 조금 처졌던 날도 메모에 담겨 있어요. 몸의 느낌을 나눠 주셔서 고마워요.",
    );
  });

  it("accepts null for the optional closing and ignores null keys a provider fills in", async () => {
    const result = await runBrief(weekly(), answer({ observations: [{ kind: "energy", leaning: "steady", theme: null }], closing: null }));
    expect(result).toMatchObject({ fallback: false, contentMd: expect.stringMatching(/Energy was most often steady on the days you noted it\.$/u) });
  });

  const rejected: Array<[string, unknown]> = [
    // Cross-check against the payload (zod-valid shapes).
    ["a trend direction against the rateDelta sign", { observations: [{ kind: "trend", marker: "coldHandsFeet", direction: "more_often" }] }],
    ["a flat marker called more often", { observations: [{ kind: "trend", marker: "sleepGood", direction: "more_often" }] }],
    ["a moved marker called about the same", { observations: [{ kind: "trend", marker: "digestionGood", direction: "about_the_same" }] }],
    ["a trend for a marker with a null rateDelta", { observations: [{ kind: "trend", marker: "pelvicTwinge", direction: "about_the_same" }] }],
    ["a non-max energy leaning", { observations: [{ kind: "energy", leaning: "good" }] }],
    ["an unknown supplement name", { observations: [{ kind: "supplement_logged", name: "Magnesium" }] }],
    ["a supplement name that differs in case", { observations: [{ kind: "supplement_logged", name: "inositol" }] }],
    ["a regimen label as a supplement", { observations: [{ kind: "supplement_logged", name: "한약 Batch #2" }] }],
    ["a duplicate energy", { observations: [{ kind: "energy", leaning: "steady" }, { kind: "energy", leaning: "steady" }] }],
    [
      "a duplicate marker",
      {
        observations: [
          { kind: "trend", marker: "coldHandsFeet", direction: "less_often" },
          { kind: "trend", marker: "coldHandsFeet", direction: "less_often" },
        ],
      },
    ],
    ["a duplicate theme", { observations: [{ kind: "note_theme", theme: "lower_energy" }, { kind: "note_theme", theme: "lower_energy" }] }],
    ["a theme no snippet cues", { observations: [{ kind: "note_theme", theme: "calmer_days" }] }],
    [
      "a duplicate supplement",
      { observations: [{ kind: "supplement_logged", name: "Inositol" }, { kind: "supplement_logged", name: "Inositol" }] },
    ],
    // zod: shape, enums, counts, extra keys.
    [
      "more than 3 observations",
      {
        observations: [
          { kind: "energy", leaning: "steady" },
          { kind: "trend", marker: "coldHandsFeet", direction: "less_often" },
          { kind: "note_theme", theme: "lower_energy" },
          { kind: "supplement_logged", name: "Inositol" },
        ],
      },
    ],
    ["no observations", { observations: [] }],
    ["an extra key on an observation", { observations: [{ kind: "energy", leaning: "steady", note: "Energy was steady." }] }],
    ["an extra top-level key", { observations: [{ kind: "energy", leaning: "steady" }], narrative: "Energy was steady." }],
    ["an unknown kind", { observations: [{ kind: "cycle", phase: "luteal" }] }],
    ["an unknown marker", { observations: [{ kind: "trend", marker: "cramps", direction: "less_often" }] }],
    ["an unknown closing", { observations: [{ kind: "energy", leaning: "steady" }], closing: "see_you_soon" }],
    ["the v4 narrative shape", { narrative: "Energy was mostly steady." }],
    // Hostile free text inside an otherwise valid JSON field.
    ["free text as a theme", { observations: [{ kind: "note_theme", theme: "Your period will come in 2 weeks" }] }],
    ["free text as a direction", { observations: [{ kind: "trend", marker: "coldHandsFeet", direction: "will return soon" }] }],
    ["free text as a leaning", { observations: [{ kind: "energy", leaning: "low, see a doctor" }] }],
    ["free text as a closing", { observations: [{ kind: "energy", leaning: "steady" }], closing: "Your period will come in 2 weeks." }],
    ["free text as a supplement name", { observations: [{ kind: "supplement_logged", name: "Your period will come in 2 weeks" }] }],
    ["a 201-character supplement name", { observations: [{ kind: "supplement_logged", name: "x".repeat(201) }] }],
  ];

  it.each(rejected)("rejects %s → invalid_output → template", async (_label, selection) => {
    const prepared = prepareBrief(baseInput({ kind: "obgyn_visit", language: "en" }));
    const result = await runBrief(prepared, answer(selection));
    expect(result).toEqual({
      contentMd: composeFallbackBrief({ kind: "obgyn_visit", language: "en", lookbackDays: 30, stats: stats() }),
      modelUsed: FALLBACK_MODEL_USED,
      fallback: true,
      fallbackReason: "invalid_output",
    });
    expect(result.contentMd).not.toMatch(/period|2 weeks|doctor|narrative/iu);
  });

  it("a note theme needs a cued snippet; an energy leaning needs logged energy", async () => {
    const quiet = stats({ energyDistribution: { low: 0, steady: 0, good: 0 } });
    const prepared = prepareBrief(baseInput({ kind: "weekly_reflection", lookbackDays: 7, stats: quiet, notes: [] }));
    expect(prepared.choices).toMatchObject({ energyLeaning: null, themes: [], supplements: [{ name: "Inositol" }, { name: "Vitamin D" }] });
    for (const observation of [
      { kind: "note_theme", theme: "calmer_days" },
      { kind: "note_theme", theme: "everyday_moments" },
      { kind: "energy", leaning: "low" },
      { kind: "energy", leaning: "steady" },
    ]) {
      expect(await runBrief(prepared, answer({ observations: [observation] }))).toMatchObject({ fallback: true, fallbackReason: "invalid_output" });
    }
    expect(await runBrief(prepared, answer({ observations: [{ kind: "supplement_logged", name: "Vitamin D" }] }))).toMatchObject({
      fallback: false,
    });
  });

  it("energy ties (BLOCKER 1, intended change): every tied leaning is invalid_output; only a strict unique top passes", async () => {
    const run = (energyDistribution: WindowStats["energyDistribution"], leaning: string) =>
      runBrief(
        prepareBrief(baseInput({ kind: "weekly_reflection", lookbackDays: 7, stats: stats({ energyDistribution }) })),
        answer({ observations: [{ kind: "energy", leaning }] }),
      );
    for (const [energy, leaning] of [
      [{ low: 4, steady: 1, good: 4 }, "low"],
      [{ low: 4, steady: 1, good: 4 }, "good"],
      [{ low: 4, steady: 1, good: 4 }, "steady"],
      [{ low: 3, steady: 3, good: 3 }, "steady"],
      [{ low: 0, steady: 2, good: 2 }, "good"],
    ] as const) {
      expect(await run(energy, leaning)).toMatchObject({ fallback: true, fallbackReason: "invalid_output" });
    }
    expect(await run({ low: 4, steady: 1, good: 5 }, "good")).toMatchObject({
      fallback: false,
      contentMd: expect.stringContaining("Energy was most often good on the days you noted it."),
    });
    expect(await run({ low: 4, steady: 1, good: 5 }, "low")).toMatchObject({ fallback: true, fallbackReason: "invalid_output" });
    expect([
      energyLeaning({ low: 4, steady: 1, good: 4 }),
      energyLeaning({ low: 0, steady: 0, good: 0 }),
      energyLeaning({ low: 1, steady: 0, good: 0 }),
      energyLeaning({ low: 2, steady: 3, good: 2 }),
      energyLeaning({ low: 2, steady: 3, good: 4 }),
    ]).toEqual([null, null, "low", "steady", "good"]);
    // Only a tie and nothing else: nothing to select, no provider call.
    const onlyTie = prepareBrief(
      baseInput({ stats: { ...EMPTY_WINDOW, daysLogged: 2, energyDistribution: { low: 1, steady: 1, good: 0 } }, notes: [] }),
    );
    expect(hasAnyChoice(onlyTie.choices)).toBe(false);
    expect(await runBrief(onlyTie, answer({ observations: [{ kind: "energy", leaning: "low" }] }))).toMatchObject({
      fallbackReason: "no_observations",
    });
  });

  it("the trend cross-check uses the 0.05 threshold on each side", () => {
    expect([0.05, 0.049, 0, -0.049, -0.05, null].map(trendChoice)).toEqual([
      "more_often",
      "about_the_same",
      "about_the_same",
      "about_the_same",
      "less_often",
      null,
    ]);
    const c = (rate: number | null): BriefChoices => ({
      rateDelta: { coldHandsFeet: rate, lowerAbdomenCold: null, digestionGood: null, sleepGood: null, bloating: null, pelvicTwinge: null },
      energyLeaning: null,
      themes: [],
      supplements: [],
    });
    const pick = (direction: string): BriefSelection =>
      BriefSelectionSchema.parse({ observations: [{ kind: "trend", marker: "coldHandsFeet", direction }] });
    expect(resolveSelection(pick("more_often"), c(0.05))).toEqual({
      observations: [{ kind: "trend", marker: "coldHandsFeet", direction: "more_often", strength: "slight" }],
    });
    expect(resolveSelection(pick("about_the_same"), c(0.05))).toBeNull();
    expect(resolveSelection(pick("about_the_same"), c(-0.049))).not.toBeNull();
    expect(resolveSelection(pick("less_often"), c(-0.05))).not.toBeNull();
    expect(resolveSelection(pick("less_often"), c(null))).toBeNull();
    expect(hasAnyChoice(c(null))).toBe(false);
    expect(hasAnyChoice(c(0))).toBe(true);
  });

  it.each<[number, "slight" | "clear", string, string]>([
    // BLOCKER 2: the qualifier comes from |rateDelta| (TREND_CLEAR = 0.25), never from the LLM.
    [0.05, "slight", "In the second half, good sleep showed up a little more often.", "후반부에는 숙면이 조금 더 자주 나타났어요."],
    [0.249, "slight", "In the second half, good sleep showed up a little more often.", "후반부에는 숙면이 조금 더 자주 나타났어요."],
    [0.25, "clear", "In the second half, good sleep showed up more often.", "후반부에는 숙면이 더 자주 나타났어요."],
    [1, "clear", "In the second half, good sleep showed up more often.", "후반부에는 숙면이 더 자주 나타났어요."],
    [-0.249, "slight", "In the second half, good sleep showed up a little less often.", "후반부에는 숙면이 조금 덜 나타났어요."],
    [-0.25, "clear", "In the second half, good sleep showed up less often.", "후반부에는 숙면이 덜 나타났어요."],
    [-1, "clear", "In the second half, good sleep showed up less often.", "후반부에는 숙면이 덜 나타났어요."],
  ])("trend qualifier at rateDelta %s → %s", async (rate, strength, en, ko) => {
    expect(TREND_CLEAR).toBe(0.25);
    expect(trendStrength(rate)).toBe(strength);
    const direction = rate > 0 ? "more_often" : "less_often";
    const s = stats({ constitutionalTrends: { ...stats().constitutionalTrends, rateDelta: { ...stats().constitutionalTrends.rateDelta, sleepGood: rate } } });
    for (const [language, expected] of [["en", en], ["ko", ko]] as const) {
      const prepared = prepareBrief(baseInput({ kind: "obgyn_visit", language, stats: s }));
      const result = await runBrief(prepared, answer({ observations: [{ kind: "trend", marker: "sleepGood", direction }] }));
      expect(result.fallback).toBe(false);
      expect(result.contentMd).toContain(expected);
    }
  });

  it("the selection schema rejects non-objects and non-object observations", () => {
    for (const value of [null, "observations", [], 3, { observations: [null] }, { observations: [["energy", "steady"]] }, { observations: "energy" }]) {
      expect(BriefSelectionSchema.safeParse(value).success).toBe(false);
    }
    expect(BriefSelectionSchema.parse({ observations: [{ kind: "energy", leaning: "low", theme: null }], closing: null })).toEqual({
      observations: [{ kind: "energy", leaning: "low" }],
    });
  });

  it("N2 / N9: a supplement renders the matched choice's display name, never the LLM string or a placeholder", async () => {
    const s = stats({ supplementDays: [{ name: `${SYNTHETIC_CLINIC_NAME} 처방 ${SYNTHETIC_PHONE}`, days: 1 }, { name: "Magnesium <glycinate>", days: 2 }] });
    const ctx = buildScrubContext([{ clinicName: SYNTHETIC_CLINIC_NAME }]);
    for (const language of LANGUAGES) {
      const prepared = prepareBrief(baseInput({ kind: "weekly_reflection", language, lookbackDays: 7, stats: s, ctx }));
      const result = await runBrief(
        prepared,
        answer({
          observations: [
            { kind: "supplement_logged", name: "[clinic] 처방 [phone]" },
            { kind: "supplement_logged", name: "Magnesium <glycinate>" },
          ],
        }),
      );
      expect(result.fallback).toBe(false);
      expect(result.contentMd).toContain(`${SYNTHETIC_CLINIC_NAME} 처방 ${SYNTHETIC_PHONE}`);
      expect(result.contentMd).toContain("Magnesium glycinate");
      expect(result.contentMd).not.toMatch(/\[clinic\]|\[phone\]|[<>]/u);
    }
    const c: BriefChoices = { ...weekly().choices, supplements: [{ name: "Mg", display: "Magnesium" }] };
    const r = resolveSelection(BriefSelectionSchema.parse({ observations: [{ kind: "supplement_logged", name: "Mg" }] }), c);
    expect(r).toEqual({ observations: [{ kind: "supplement_logged", display: "Magnesium" }] });
    expect(renderNarrative("weekly_reflection", "en", null, r ?? { observations: [] }).text).toBe("In this window, Magnesium was logged.");
  });

  it("the guard still backstops rendered text: hand-built choices offering an unsafe name → guard_rejected", async () => {
    const prepared = weekly();
    const handBuilt = { ...prepared, choices: { ...prepared.choices, supplements: [{ name: "Prenatal multi", display: "Prenatal multi" }] } };
    const result = await runBrief(handBuilt, answer({ observations: [{ kind: "supplement_logged", name: "Prenatal multi" }] }));
    expect(result).toEqual({
      contentMd: fallbackNarrative("weekly_reflection", "en", stats()),
      modelUsed: FALLBACK_MODEL_USED,
      fallback: true,
      fallbackReason: "guard_rejected",
    });
  });

  const failing: Array<[string, () => Promise<unknown>, BriefFallbackReason]> = [
    ["provider error", async () => Promise.reject(new Error("boom")), "provider_error"],
    ["timeout", async () => Promise.reject(new LlmProviderError("timeout", "t")), "timeout"],
    ["invalid JSON", async () => "not json", "invalid_output"],
    ["schema mismatch", async () => ({ text: "Energy was steady." }), "invalid_output"],
    ["a v4 narrative (free text)", async () => ({ narrative: "Your next period may come soon." }), "invalid_output"],
    ["a cross-check failure", async () => ({ observations: [{ kind: "energy", leaning: "low" }] }), "invalid_output"],
  ];

  it.each(failing)("falls back on %s (weekly) with fallbackReason %s", async (_label, impl, fallbackReason) => {
    expect(await runBrief(weekly(), spyProvider(impl))).toEqual({
      contentMd: fallbackNarrative("weekly_reflection", "en", stats()),
      modelUsed: FALLBACK_MODEL_USED,
      fallback: true,
      fallbackReason,
    });
  });

  it.each(failing)("falls back on %s (clinic keeps the deterministic header)", async (_label, impl, fallbackReason) => {
    const prepared = prepareBrief(baseInput({ kind: "obgyn_visit", language: "ko" }));
    const result = await runBrief(prepared, spyProvider(impl));
    expect(result).toMatchObject({ modelUsed: FALLBACK_MODEL_USED, fallback: true, fallbackReason });
    expect(result.contentMd).toBe(`${prepared.headerMd}\n\n## 기록 돌아보기\n\n${fallbackNarrative("obgyn_visit", "ko", stats())}\n\n${KO_DISCLAIMER}`);
  });

  it("times out a hanging provider with a real abort (minimum brief timeout)", async () => {
    vi.stubEnv("LLM_TIMEOUT_BRIEF_MS", "1000");
    const hang = spyProvider(() => new Promise(() => undefined));
    const start = performance.now();
    const result = await runBrief(weekly(), hang);
    expect(result).toMatchObject({ fallback: true, modelUsed: FALLBACK_MODEL_USED, fallbackReason: "timeout" });
    expect(performance.now() - start).toBeLessThan(2000);
    expect(hang.calls[0].signal.aborted).toBe(true);
  });

  it("falls back without calling the provider on an invalid env or a forged payload", async () => {
    const spy = answer({ observations: [{ kind: "energy", leaning: "steady" }] });
    const prepared = weekly();
    vi.stubEnv("LLM_TIMEOUT_BRIEF_MS", "soon");
    expect(await runBrief(prepared, spy)).toMatchObject({ fallback: true, modelUsed: FALLBACK_MODEL_USED, fallbackReason: "not_configured" });
    vi.unstubAllEnvs();
    const forged = { ...prepared, payload: Object.freeze({ json: prepared.payload.json }) as unknown as SanitizedLlmPayload };
    expect(await runBrief(forged, spy)).toMatchObject({ fallback: true, modelUsed: FALLBACK_MODEL_USED, fallbackReason: "pii_blocked" });
    expect(spy.calls).toHaveLength(0);
  });

  it("uses a stats-free template when a hand-built PreparedBrief has unusable stats, and never throws", async () => {
    const odd = (badStats: unknown, kind: BriefKind, language: Language): PreparedBrief => ({
      kind,
      language,
      lookbackDays: 7,
      headerMd: kind === "weekly_reflection" ? "" : "# Header",
      payload: toSanitizedLlmPayload({ task: "weekly_brief" }, {}),
      choices: prepareBrief(baseInput()).choices,
      inputDigest: "x",
      stats: badStats as WindowStats,
    });
    const fail = spyProvider(async () => Promise.reject(new Error("down")));
    expect(await runBrief(odd("nope", "weekly_reflection", "en"), fail)).toEqual({
      contentMd: "Thank you for checking in this week. Take things at whatever pace feels right.",
      modelUsed: FALLBACK_MODEL_USED,
      fallback: true,
      fallbackReason: "provider_error",
    });
    expect((await runBrief(odd(undefined, "weekly_reflection", "ko"), fail)).contentMd).toBe(
      "이번 주도 기록해 주셔서 고마워요. 편한 속도로 이어 가면 충분해요.",
    );
    expect((await runBrief(odd({ ...stats(), daysLogged: -1 }, "hanuiwon_visit", "en"), fail)).contentMd).toBe(
      `# Header\n\n## Reflection\n\nThe summary above lists what was logged in this window. A written reflection was not prepared this time, so the table is a good place to start the conversation.\n\n${EN_DISCLAIMER}`,
    );
    // A PreparedBrief without choices is malformed: provider_error, no provider call.
    const valid = answer({ observations: [{ kind: "energy", leaning: "steady" }] });
    const noChoices = { ...odd(stats(), "weekly_reflection", "en"), choices: undefined as unknown as BriefChoices };
    expect(await runBrief(noChoices, valid)).toMatchObject({ fallback: true, fallbackReason: "provider_error" });
    expect(valid.calls).toHaveLength(0);
  });

  it("renders without the opener when the prepared stats are unusable but the payload is valid", async () => {
    const prepared = { ...weekly(), stats: "nope" as unknown as WindowStats };
    expect(await runBrief(prepared, answer({ observations: [{ kind: "energy", leaning: "steady" }] }))).toEqual({
      contentMd: "Energy was most often steady on the days you noted it.",
      modelUsed: "spy:spy-1",
      fallback: false,
      fallbackReason: null,
    });
  });

  it("a forged payload still gets the full fallback from the prepared stats", async () => {
    const prepared = prepareBrief(baseInput({ kind: "obgyn_visit", language: "en" }));
    const forged = { ...prepared, payload: { json: "{" } as unknown as SanitizedLlmPayload };
    expect(await runBrief(forged)).toEqual({
      contentMd: composeFallbackBrief({ kind: "obgyn_visit", language: "en", lookbackDays: 30, stats: stats() }),
      modelUsed: FALLBACK_MODEL_USED,
      fallback: true,
      fallbackReason: "pii_blocked",
    });
  });

  it("a malformed PreparedBrief (unknown kind) is a provider_error fallback, never a throw", async () => {
    const spy = answer({ observations: [{ kind: "energy", leaning: "steady" }] });
    const result = await runBrief({ ...weekly(), kind: "bogus" as BriefKind }, spy);
    expect(result).toMatchObject({ fallback: true, modelUsed: FALLBACK_MODEL_USED, fallbackReason: "provider_error" });
    expect(spy.calls).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

describe("renderNarrative and the reviewed templates", () => {
  const NAMES = [
    "Inositol",
    "Vitamin D",
    "Magnesium",
    "Omega 3",
    "마그네슘",
    "이노시톨",
    "Myo-Inositol 2000mg",
    "NAC",
    "철분제",
    `${SYNTHETIC_CLINIC_NAME} 처방 ${SYNTHETIC_PHONE}`,
  ];
  const OBSERVATIONS: ResolvedObservation[] = [
    ...TREND_MARKERS.flatMap((marker) =>
      TREND_DIRECTIONS.flatMap((direction) => (["slight", "clear"] as const).map((strength): ResolvedObservation => ({ kind: "trend", marker, direction, strength }))),
    ),
    ...ENERGY_LEANINGS.map((leaning): ResolvedObservation => ({ kind: "energy", leaning })),
    ...NOTE_THEMES.map((theme): ResolvedObservation => ({ kind: "note_theme", theme })),
    ...NAMES.map((display): ResolvedObservation => ({ kind: "supplement_logged", display })),
  ];
  const namesOf = (o: ResolvedObservation) => (o.kind === "supplement_logged" ? [o.display] : []);

  it.each(LANGUAGES)("[%s] every enum value renders to one calm sentence that passes the guard on its own", (language) => {
    for (const kind of KINDS) {
      for (const observation of OBSERVATIONS) {
        const rendered = renderNarrative(kind, language, null, { observations: [observation] });
        expect(rendered.text).toBe(renderObservation(observation, language));
        expect(rendered.allowance).toEqual(allowance([], namesOf(observation)));
        expect(guardNarrative(rendered.text, language, kind, rendered.allowance)).toEqual({ ok: true });
      }
      for (const closing of CLOSINGS) {
        expect(guardNarrative(BRIEF_TEMPLATES[language].closing[closing], language, kind)).toEqual({ ok: true });
      }
      for (const d of [1, 22, 90]) {
        expect(guardNarrative(BRIEF_TEMPLATES[language].opener[kind](d, 90), language, kind, allowance([d, 90]))).toEqual({ ok: true });
      }
    }
  });

  it.each(LANGUAGES)("[%s] every adjacent pair (opener, observations, closing) passes the guard together", (language) => {
    const t = BRIEF_TEMPLATES[language];
    const units = [
      ...OBSERVATIONS.map((o) => ({ text: renderObservation(o, language), names: namesOf(o) })),
      ...CLOSINGS.map((c) => ({ text: t.closing[c], names: [] as string[] })),
    ];
    let checked = 0;
    for (const kind of KINDS) {
      for (const first of [{ text: t.opener[kind](22, 30), names: [] as string[] }, ...units]) {
        for (const second of units) {
          const result = guardNarrative(`${first.text} ${second.text}`, language, kind, allowance([22, 30], [...first.names, ...second.names]), RENDERED_WEEKLY_MAX_SENTENCES);
          expect(result, `${first.text} ${second.text}`).toEqual({ ok: true });
          checked += 1;
        }
      }
    }
    expect(checked).toBe(3 * (units.length + 1) * units.length);
  });

  it("templates: plurality energy wording, no pace or logging closing, the N4 supplement sentence", () => {
    expect(BRIEF_TEMPLATES.en.energy).toEqual({
      steady: "Energy was most often steady on the days you noted it.",
      good: "Energy was most often good on the days you noted it.",
      low: "Energy was most often low on the days you noted it.",
    });
    expect(BRIEF_TEMPLATES.ko.energy).toEqual({
      steady: "기록한 날의 에너지는 '보통'인 날이 가장 많았어요.",
      good: "기록한 날의 에너지는 '좋음'인 날이 가장 많았어요.",
      low: "기록한 날의 에너지는 '낮음'인 날이 가장 많았어요.",
    });
    expect(BRIEF_TEMPLATES.en.closing).toEqual({
      thank_you: "Thanks for sharing how your body felt.",
      rest_well: "Wishing you restful days.",
      be_gentle: "Be gentle with yourself.",
    });
    expect(BRIEF_TEMPLATES.ko.closing).toEqual({
      thank_you: "몸의 느낌을 나눠 주셔서 고마워요.",
      rest_well: "편안한 날들 보내세요.",
      be_gentle: "스스로에게 다정하게 대해 주세요.",
    });
    for (const language of LANGUAGES) {
      for (const text of Object.values(BRIEF_TEMPLATES[language].closing)) expect(text).not.toMatch(/pace|속도|기록|log|check/iu);
    }
    expect(BRIEF_TEMPLATES.en.supplement("Inositol")).toBe("In this window, Inositol was logged.");
    // The name modifies 기록 ("Inositol 기록이"): 이 follows 기록, whatever the name ends with.
    expect(BRIEF_TEMPLATES.ko.supplement("마그네슘")).toBe("이번 기간에 마그네슘 기록이 있었어요.");
    expect(BRIEF_TEMPLATES.ko.supplement("비타민D")).toBe("이번 기간에 비타민D 기록이 있었어요.");
  });

  it("the longest render (opener, 3 observations, closing) fits the weekly limit, and its allowance is exactly what was rendered", () => {
    const selection: BriefSelection = {
      observations: [
        { kind: "trend", marker: "lowerAbdomenCold", direction: "about_the_same" },
        { kind: "supplement_logged", name: "Vitamin D" },
        { kind: "note_theme", theme: "lower_energy" },
      ],
      closing: "rest_well",
    };
    const choices = prepareBrief(baseInput()).choices;
    for (const language of LANGUAGES) {
      const rendered = renderNarrative("weekly_reflection", language, stats(), resolved(selection, choices));
      expect(rendered.allowance).toEqual(allowance([22, 30], ["Vitamin D"]));
      expect(guardNarrative(rendered.text, language, "weekly_reflection", rendered.allowance, RENDERED_WEEKLY_MAX_SENTENCES)).toEqual({ ok: true });
      // Any other number fails the backstop.
      expect(guardNarrative(`${rendered.text.slice(0, -1)} 7.`, language, "obgyn_visit", rendered.allowance)).toEqual({ ok: false, reason: "unlisted_number" });
    }
    expect(renderNarrative("weekly_reflection", "en", stats(), resolved(selection, choices)).text).toBe(
      "You checked in on 22 of these 30 days, and each entry adds to a clearer picture. Across both halves, lower-abdomen coldness stayed about the same. In this window, Vitamin D was logged. Some days your energy felt lower, as you described. Wishing you restful days.",
    );
    expect(renderNarrative("weekly_reflection", "ko", stats(), resolved(selection, choices)).text).toBe(
      "이번 30일 중 22일을 기록했고, 하나하나가 몸의 흐름을 보여 줘요. 아랫배 냉감은 전반부와 후반부가 비슷했어요. 이번 기간에 Vitamin D 기록이 있었어요. 기운이 조금 처졌던 날도 메모에 담겨 있어요. 편안한 날들 보내세요.",
    );
    // No opener without logged days.
    expect(renderNarrative("weekly_reflection", "en", VARIANTS.no_data, { observations: [{ kind: "energy", leaning: "low" }] })).toEqual({
      text: "Energy was most often low on the days you noted it.",
      allowance: allowance([]),
    });
  });

  it("Korean particles follow the final consonant (Latin endings count as open)", () => {
    expect([subjectParticle("손발 냉증"), subjectParticle("편한 소화"), subjectParticle("Inositol")]).toEqual(["이", "가", "가"]);
    expect([topicParticle("숙면"), topicParticle("편한 소화"), topicParticle("NAC")]).toEqual(["은", "는", "는"]);
    expect(renderObservation({ kind: "trend", marker: "digestionGood", direction: "about_the_same", strength: "slight" }, "ko")).toBe(
      "편한 소화는 전반부와 후반부가 비슷했어요.",
    );
    expect(renderObservation({ kind: "trend", marker: "digestionGood", direction: "more_often", strength: "slight" }, "ko")).toBe(
      "후반부에는 편한 소화가 조금 더 자주 나타났어요.",
    );
    expect(renderObservation({ kind: "trend", marker: "digestionGood", direction: "more_often", strength: "clear" }, "ko")).toBe(
      "후반부에는 편한 소화가 더 자주 나타났어요.",
    );
  });
});

/* ------------------------------------------------------------------ */
/* composeFallbackBrief                                                */
/* ------------------------------------------------------------------ */

describe("composeFallbackBrief", () => {
  const failing = () => spyProvider(async () => Promise.reject(new LlmProviderError("provider_error", "down")));
  const LOOKBACK: Record<BriefKind, 7 | 30 | 60 | 90> = { weekly_reflection: 7, hanuiwon_visit: 30, obgyn_visit: 60 };

  it.each(
    KINDS.flatMap((kind) =>
      LANGUAGES.flatMap((language) => Object.keys(VARIANTS).map((variant) => [kind, language, variant as keyof typeof VARIANTS] as const)),
    ),
  )("%s · %s · %s is byte-identical to runBrief's fallback", async (kind, language, variant) => {
    const s = VARIANTS[variant];
    const lookbackDays = LOOKBACK[kind];
    const prepared = prepareBrief(baseInput({ kind, language, lookbackDays, stats: s }));
    const viaRun = await runBrief(prepared, failing());
    expect(viaRun).toMatchObject({ fallback: true, modelUsed: FALLBACK_MODEL_USED });
    expect(composeFallbackBrief({ kind, language, lookbackDays, stats: s })).toBe(viaRun.contentMd);
  });

  it("matches runBrief's fallback on seed data in both languages", async () => {
    for (const kind of KINDS) {
      for (const language of LANGUAGES) {
        const input = seedInput(kind, language, "transition-60");
        const viaRun = await runBrief(prepareBrief(input), failing());
        expect(composeFallbackBrief(input)).toBe(viaRun.contentMd);
      }
    }
  });

  it("weekly is the template narrative only; clinic is header + reflection heading + template + disclaimer", () => {
    expect(composeFallbackBrief({ kind: "weekly_reflection", language: "ko", lookbackDays: 7, stats: stats() })).toBe(
      fallbackNarrative("weekly_reflection", "ko", stats()),
    );
    expect(composeFallbackBrief({ kind: "obgyn_visit", language: "en", lookbackDays: 30, stats: stats() })).toBe(
      `${renderClinicHeaderMd(stats(), "obgyn_visit", "en", 30)}\n\n## Reflection\n\n${fallbackNarrative("obgyn_visit", "en", stats())}\n\n_This brief summarizes logged observations only. It is not a diagnosis or treatment advice._`,
    );
    expect(composeFallbackBrief({ kind: "hanuiwon_visit", language: "ko", lookbackDays: 90, stats: stats() })).toBe(
      `${renderClinicHeaderMd(stats(), "hanuiwon_visit", "ko", 90)}\n\n## 기록 돌아보기\n\n${fallbackNarrative("hanuiwon_visit", "ko", stats())}\n\n_이 요약은 기록된 관찰만 정리한 것으로, 진단이나 치료 조언이 아니에요._`,
    );
  });

  it.each(CLINIC_KINDS.flatMap((kind) => LANGUAGES.map((language) => [kind, language] as const)))(
    "suppressed count (%s · %s): stated plainly, never Day null, N/A or a blank cell",
    (kind, language) => {
      const md = composeFallbackBrief({ kind, language, lookbackDays: 30, stats: VARIANTS.suppressed });
      expect(md).toContain(
        language === "en"
          ? "| Days without natural bleed | Count paused while the pill regimen is active (no count yet) |"
          : "| 자연 생리 없이 지난 일수 | 피임약 복용 중이라 아직 세지 않음 (집계 전) |",
      );
      expect(md).not.toMatch(/\bnull\b|N\/A|undefined|NaN|Day null/u);
      expect(md).not.toMatch(/\|[ \t]*\|/u);
      const narrative = md.split(/\n\n## (?:Reflection|기록 돌아보기)\n\n/u)[1].split("\n\n")[0];
      expect(guardNarrative(narrative, language, kind, templateAllowance(VARIANTS.suppressed))).toEqual({ ok: true });
    },
  );

  it("works without a PreparedBrief, even for stats that make prepareBrief throw PiiLeakError", () => {
    const leaky = stats({ energyDistribution: { low: 1234567890, steady: 1, good: 1 } });
    expect(() => prepareBrief(baseInput({ stats: leaky }))).toThrow(PiiLeakError);
    const md = composeFallbackBrief({ kind: "obgyn_visit", language: "en", lookbackDays: 30, stats: leaky });
    expect(md.startsWith("# OB/GYN Visit Brief")).toBe(true);
    expect(md.endsWith("_This brief summarizes logged observations only. It is not a diagnosis or treatment advice._")).toBe(true);
  });

  it("prepareBrief snapshots the raw stats, so later caller mutation cannot change the fallback", async () => {
    const s = structuredClone(stats());
    const prepared = prepareBrief(baseInput({ kind: "hanuiwon_visit", stats: s }));
    expect(prepared.stats).toEqual(stats());
    expect(prepared.stats).not.toBe(s);
    s.daysLogged = 3;
    s.activeRegimens = [];
    const viaRun = await runBrief(prepared, failing());
    expect(viaRun.contentMd).toBe(composeFallbackBrief({ kind: "hanuiwon_visit", language: "en", lookbackDays: 30, stats: stats() }));
    expect(viaRun.contentMd.startsWith(prepared.headerMd)).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Mock brief selection                                                */
/* ------------------------------------------------------------------ */

describe("mockBriefSelection", () => {
  const rates = (over: Partial<WindowStats["constitutionalTrends"]["rateDelta"]>) => {
    const base = stats();
    const flat = { coldHandsFeet: 0, lowerAbdomenCold: 0, digestionGood: 0, sleepGood: 0, bloating: 0, pelvicTwinge: null };
    return { ...base.constitutionalTrends, rateDelta: { ...flat, ...over } };
  };
  /** The real path: the mock reads the prepared payload; the selection must pass zod, the cross-check and the guard. */
  const select = (kind: BriefKind, language: Language, s: WindowStats, notes: PrepareBriefInput["notes"] = []) => {
    const prepared = prepareBrief(baseInput({ kind, language, stats: s, notes }));
    const raw = mockBriefSelection(JSON.parse(prepared.payload.json));
    if (raw === null) throw new Error("expected a selection");
    const parsed = BriefSelectionSchema.safeParse(raw);
    const selectable = hasAnyChoice(prepared.choices);
    expect(parsed.success).toBe(selectable);
    if (!parsed.success) return { selection: raw, text: null };
    const rendered = renderNarrative(kind, language, prepared.stats, resolved(parsed.data, prepared.choices));
    expect(guardNarrative(rendered.text, language, kind, rendered.allowance, RENDERED_WEEKLY_MAX_SENTENCES)).toEqual({ ok: true });
    return { selection: parsed.data, text: rendered.text };
  };

  it.each<[Partial<WindowStats>, BriefSelection["observations"][number]]>([
    [{ constitutionalTrends: rates({ digestionGood: 0.2 }) }, { kind: "trend", marker: "digestionGood", direction: "more_often" }],
    [{ constitutionalTrends: rates({ bloating: -0.1 }) }, { kind: "trend", marker: "bloating", direction: "less_often" }],
    [{ constitutionalTrends: rates({ bloating: -0.1, coldHandsFeet: 0.3 }) }, { kind: "trend", marker: "coldHandsFeet", direction: "more_often" }],
    [{ constitutionalTrends: rates({}) }, { kind: "trend", marker: "coldHandsFeet", direction: "about_the_same" }],
    [{ constitutionalTrends: rates({ coldHandsFeet: null }) }, { kind: "trend", marker: "lowerAbdomenCold", direction: "about_the_same" }],
  ])("trend case %# → %j", (over, expected) => {
    expect(select("weekly_reflection", "en", stats(over)).selection.observations[0]).toEqual(expected);
  });

  it.each<[WindowStats["energyDistribution"], string | null, string]>([
    [{ low: 1, steady: 2, good: 5 }, "good", "rest_well"],
    [{ low: 6, steady: 2, good: 5 }, "low", "be_gentle"],
    [{ low: 1, steady: 4, good: 2 }, "steady", "rest_well"],
    // Ties: the mock skips energy.
    [{ low: 3, steady: 3, good: 3 }, null, "thank_you"],
    [{ low: 3, steady: 1, good: 3 }, null, "thank_you"],
  ])("energy %j → the strict top %s, closing %s", (energyDistribution, leaning, closing) => {
    const { selection } = select("weekly_reflection", "en", stats({ energyDistribution }));
    expect(selection.observations.find((o) => o.kind === "energy")).toEqual(leaning === null ? undefined : { kind: "energy", leaning });
    expect(selection.closing).toBe(closing);
  });

  it("orders observations per kind and caps them at 3", () => {
    const notes = [{ logDate: "2026-12-10", rawNote: "저녁에 산책함" }];
    const kinds = (kind: BriefKind) => select(kind, "en", stats(), notes).selection.observations.map((o) => o.kind);
    expect(kinds("weekly_reflection")).toEqual(["trend", "energy", "note_theme"]);
    expect(kinds("hanuiwon_visit")).toEqual(["trend", "note_theme", "energy"]);
    expect(kinds("obgyn_visit")).toEqual(["trend", "supplement_logged", "energy"]);
  });

  it("no energy: no energy observation and the thank-you closing", () => {
    const { selection, text } = select("obgyn_visit", "en", stats({ energyDistribution: { low: 0, steady: 0, good: 0 } }));
    expect(selection).toEqual({
      observations: [
        { kind: "trend", marker: "coldHandsFeet", direction: "less_often" },
        { kind: "supplement_logged", name: "Inositol" },
      ],
      closing: "thank_you",
    });
    expect(text).toBe(
      "For this OB/GYN visit, your logs cover 22 of 30 days. In the second half, cold hands and feet showed up less often. In this window, Inositol was logged. Thanks for sharing how your body felt.",
    );
  });

  it.each<[string, string]>([
    ["잠을 푹 잤음", "restful_sleep"],
    ["밤에 자꾸 깼음", "lighter_sleep"],
    ["속 편함", "easier_digestion"],
    ["저녁 먹고 더부룩", "heavier_digestion"],
    ["손발이 따뜻했음", "warmer_hands"],
    ["손발이 차가움", "colder_hands"],
    ["오후에 좀 피곤함", "lower_energy"],
    ["컨디션 좋음", "steadier_energy"],
    ["야근해서 바빴음", "busier_days"],
    ["yoga in the morning", "gentle_movement"],
    ["warm soup for dinner", "warm_meals"],
    ["relaxed weekend", "calmer_days"],
    ["새 batch 받아옴", "everyday_moments"],
  ])("note theme from %j → %s", (rawNote, theme) => {
    const { selection } = select("hanuiwon_visit", "ko", stats({ constitutionalTrends: rates({ coldHandsFeet: null, lowerAbdomenCold: null, digestionGood: null, sleepGood: null, bloating: null }) }), [
      { logDate: "2026-12-10", rawNote },
    ]);
    expect(selection.observations[0]).toEqual({ kind: "note_theme", theme });
  });

  it("nothing to select: an empty observation list (a schema failure), never free text", () => {
    expect(select("weekly_reflection", "ko", EMPTY_WINDOW)).toEqual({ selection: { observations: [], closing: "thank_you" }, text: null });
  });

  it("every mock selection passes zod, the cross-check and the guard (all markers, directions, energy tops, kinds, languages)", () => {
    const energies = [
      { low: 0, steady: 0, good: 0 },
      { low: 1, steady: 3, good: 1 },
      { low: 1, steady: 1, good: 3 },
      { low: 3, steady: 1, good: 1 },
    ];
    let checked = 0;
    for (const kind of KINDS) {
      for (const language of LANGUAGES) {
        for (const daysLogged of [0, 1, 22]) {
          for (const energyDistribution of energies) {
            for (const marker of [null, ...TREND_MARKERS]) {
              for (const rate of [0.2, -0.2]) {
                const s = stats({ daysLogged, energyDistribution, constitutionalTrends: rates(marker === null ? {} : { [marker]: rate }) });
                expect(select(kind, language, s).text).not.toBeNull();
                expect(guardNarrative(fallbackNarrative(kind, language, s), language, kind, templateAllowance(s))).toEqual({ ok: true });
                checked += 1;
              }
            }
          }
        }
      }
    }
    expect(checked).toBe(3 * 2 * 3 * 4 * 7 * 2);
  });

  it("mock briefs never fall back over both seeds, sliding 7/30/60/90-day windows (except windows with nothing to select)", async () => {
    const mock = createMockProvider();
    let checked = 0;
    let empty = 0;
    for (const name of ["transition-60", "guardrail-92"] as const) {
      const { regimens, logs, ctx } = seed(name);
      const notes = logs.map((l) => ({ logDate: l.logDate, rawNote: l.rawNote ?? "" }));
      for (let shift = -98; shift <= 7; shift += 7) {
        const today = addDays(TODAY, shift);
        for (const lookbackDays of [7, 30, 60, 90] as const) {
          const s = computeWindowStats({ dateFrom: addDays(today, -(lookbackDays - 1)), dateTo: today, logs, regimens });
          for (const kind of KINDS) {
            for (const language of LANGUAGES) {
              const prepared = prepareBrief({ kind, language, lookbackDays, stats: s, notes, ctx });
              const result = await runBrief(prepared, mock);
              if (hasAnyChoice(prepared.choices)) {
                expect(result).toMatchObject({ fallback: false, fallbackReason: null, modelUsed: "mock:mock-v1" });
              } else {
                // Nothing offered at all: no known marker, no strict energy top, no snippet, no supplement.
                expect(result).toMatchObject({ fallback: true, fallbackReason: "no_observations" });
                expect(payloadOf(prepared).choices).toMatchObject({ markers: [], energyLeanings: [], themes: [], supplementNames: [] });
                empty += 1;
              }
              expect(guardNarrative(fallbackNarrative(kind, language, s), language, kind, templateAllowance(s))).toEqual({ ok: true });
              checked += 1;
            }
          }
        }
      }
    }
    expect(checked).toBe(2 * 16 * 4 * 3 * 2);
    expect(empty).toBeLessThan(checked / 2);
  });

  it("returns null for an unreadable payload", () => {
    expect(mockBriefSelection(null)).toBeNull();
    expect(mockBriefSelection({ kind: "weekly_reflection", stats: stats() })).toBeNull();
  });
});
