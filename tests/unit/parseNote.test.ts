import { afterEach, describe, expect, it, vi } from "vitest";
import { SYNTHETIC_CLINIC_NAME, SYNTHETIC_PHONE } from "@/db/scenarios";
import { mockParseNote } from "@/lib/ai/mockProvider";
import { PARSE_NOTE_JSON_SCHEMA, PARSE_NOTE_SYSTEM_PROMPT, parseNoteWithLlm } from "@/lib/ai/parseNote";
import { LlmProviderError, type LlmJsonRequest, type LlmProvider } from "@/lib/ai/provider";
import {
  buildScrubContext,
  findPii,
  sanitizeDayContext,
  type LlmDayContext,
  type SanitizedText,
  type ScrubContext,
} from "@/lib/ai/sanitize";
import { mergeParsedNote } from "@/lib/domain/noteMerge";
import { ParsedNoteSchema, type DailyLog, type ParsedNote } from "@/lib/domain/types";

const CTX: ScrubContext = buildScrubContext([{ clinicName: SYNTHETIC_CLINIC_NAME }], { personNames: ["Jane Roe"] });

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

const EMPTY_PARSE: ParsedNote = {
  han_yak_count: null,
  han_yak_scope: null,
  cycle_signal: null,
  energy_level: null,
  body_signals: {
    cold_hands_feet: null,
    lower_abdomen_cold: null,
    digestion: null,
    sleep: null,
    bloating: null,
    pelvic_twinge: null,
    acne_flare: null,
  },
  supplements_taken: [],
  confidence_note: null,
};

/** Expected extraction: EMPTY_PARSE with `over` applied (body_signals merged per key). */
const expected = (over: Partial<Omit<ParsedNote, "body_signals">> & { body?: Partial<ParsedNote["body_signals"]> }) => {
  const { body, ...rest } = over;
  return { ...EMPTY_PARSE, ...rest, body_signals: { ...EMPTY_PARSE.body_signals, ...body } };
};

const storedLog = (over: Partial<DailyLog> = {}): DailyLog => ({
  logDate: "2026-12-01",
  hanYakDoses: 1,
  cycleSignal: "none",
  energyLevel: null,
  bodySignals: {},
  supplementsTaken: [],
  rawNote: "아침 한약 먹음",
  llmParsedJson: null,
  userVerified: true,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...over,
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/* ------------------------------------------------------------------ */
/* Prompt & schema                                                     */
/* ------------------------------------------------------------------ */

describe("PARSE_NOTE_SYSTEM_PROMPT / PARSE_NOTE_JSON_SCHEMA", () => {
  it("carries the SPEC §5.1 rules, Option A wording and mapping hints", () => {
    for (const phrase of [
      "Extract only facts explicitly stated or unmistakably implied in the note",
      "Set unmentioned fields to null (never guess)",
      "Never add, subtract, or total numbers yourself",
      'han_yak_scope to "day_total"',
      '"additional" when it adds to what was already taken',
      '"아침 한약만 먹음" → han_yak_count: 1, han_yak_scope: "day_total"',
      '"took 1 pouch" (no "only"/"too") → 1, "additional"',
      "only if cramping/pain is described",
      '"부정출혈" / "소량 출혈" / "spotting" → cycle_signal: "spotting"',
    ]) {
      expect(PARSE_NOTE_SYSTEM_PROMPT).toContain(phrase);
    }
  });

  it("matches the SPEC §5.1 Structured Outputs schema", () => {
    const props = PARSE_NOTE_JSON_SCHEMA.properties as Record<string, Record<string, unknown>>;
    expect(props.han_yak_count).toEqual({ type: "integer", nullable: true, minimum: 0 });
    expect(props.han_yak_scope).toEqual({ type: "string", nullable: true, enum: ["day_total", "additional"] });
    expect(props.energy_level).toEqual({ type: "integer", nullable: true, minimum: 1, maximum: 3 });
    expect(props.cycle_signal.enum).toEqual(["none", "spotting", "cramps", "withdrawal_bleed", "natural_period"]);
    expect(Object.keys((props.body_signals.properties as object) ?? {})).toEqual([
      "cold_hands_feet",
      "lower_abdomen_cold",
      "digestion",
      "sleep",
      "bloating",
      "pelvic_twinge",
      "acne_flare",
    ]);
    expect(PARSE_NOTE_JSON_SCHEMA.required).toEqual(["body_signals", "supplements_taken"]);
  });
});

/* ------------------------------------------------------------------ */
/* Mapping hints through the mock provider                             */
/* ------------------------------------------------------------------ */

type HintCase = [note: string, want: Parameters<typeof expected>[0]];

const KOREAN: HintCase[] = [
  ["아침 한약만 먹음", { han_yak_count: 1, han_yak_scope: "day_total" }],
  ["한약 두 번 다 먹음", { han_yak_count: 2, han_yak_scope: "day_total" }],
  ["오늘 한약 못 먹음", { han_yak_count: 0, han_yak_scope: "day_total" }],
  ["저녁 한약도 먹음", { han_yak_count: 1, han_yak_scope: "additional" }],
  ["한 포 더 먹음", { han_yak_count: 1, han_yak_scope: "additional" }],
  ["피곤함", { energy_level: 1 }],
  ["괜찮음", { energy_level: 2 }],
  ["컨디션 좋음", { energy_level: 3 }],
  ["아랫배 찌릿", { body: { pelvic_twinge: true } }],
  ["아랫배 찌릿하고 아픔", { cycle_signal: "cramps", body: { pelvic_twinge: true } }],
  ["손발 차가움", { body: { cold_hands_feet: true } }],
  ["수족냉증", { body: { cold_hands_feet: true } }],
  ["아랫배 차가움", { body: { lower_abdomen_cold: true } }],
  ["속 편함", { body: { digestion: "good" } }],
  ["더부룩", { body: { digestion: "poor", bloating: true } }],
  ["소화 안됨", { body: { digestion: "poor", bloating: true } }],
  ["부정출혈", { cycle_signal: "spotting" }],
  ["소량 출혈", { cycle_signal: "spotting" }],
  ["잠 설침, 여드름 올라옴", { body: { sleep: "poor", acne_flare: true } }],
  ["한약 택배 내일 도착 예정", {}],
];

const ENGLISH: HintCase[] = [
  ["took evening pouch too", { han_yak_count: 1, han_yak_scope: "additional" }],
  ["took 1 pouch", { han_yak_count: 1, han_yak_scope: "additional" }],
  ["took another pouch", { han_yak_count: 1, han_yak_scope: "additional" }],
  ["only took the morning pouch", { han_yak_count: 1, han_yak_scope: "day_total" }],
  ["took both pouches", { han_yak_count: 2, han_yak_scope: "day_total" }],
  ["no herbal today", { han_yak_count: 0, han_yak_scope: "day_total" }],
  ["exhausted", { energy_level: 1 }],
  ["pelvic twinge", { body: { pelvic_twinge: true } }],
  ["pelvic twinge and some cramps", { cycle_signal: "cramps", body: { pelvic_twinge: true } }],
  ["spotting", { cycle_signal: "spotting" }],
  ["cold hands and feet, bloated", { body: { cold_hands_feet: true, bloating: true } }],
  ["slept well", { body: { sleep: "good" } }],
  ["took omega-3, iron and folic acid", { supplements_taken: ["Omega-3", "Iron", "Folic Acid"] }],
];

const MIXED: HintCase[] = [
  [
    "아침 한약만 먹음, 오후에 좀 피곤하고 아랫배가 살짝 찌릿함",
    { han_yak_count: 1, han_yak_scope: "day_total", energy_level: 1, body: { pelvic_twinge: true } },
  ],
  ["morning 한약만, feeling exhausted", { han_yak_count: 1, han_yak_scope: "day_total", energy_level: 1 }],
  ["컨디션 good! 잠도 푹 잤음", { energy_level: 3, body: { sleep: "good" } }],
  [
    "한약 2번 다 먹음, 손발이 덜 차가운 느낌 feels better",
    { han_yak_count: 2, han_yak_scope: "day_total", body: { cold_hands_feet: false } },
  ],
  ["소량 출혈 조금 있었음 (spotting 정도)", { cycle_signal: "spotting" }],
  ["이노시톨이랑 비타민D 먹음, 마그네슘은 깜빡", { supplements_taken: ["Inositol", "Vitamin D"] }],
  ["took 오메가3 and 엽산", { supplements_taken: ["Omega-3", "Folic Acid"] }],
  ["저녁에 한 포 먹음, 속은 괜찮음", { han_yak_count: 1, han_yak_scope: "additional" }],
];

describe("mock extraction — SPEC §5.1 mapping hints", () => {
  it.each([...KOREAN.map((c) => ["ko", ...c]), ...ENGLISH.map((c) => ["en", ...c]), ...MIXED.map((c) => ["mixed", ...c])] as Array<
    [string, ...HintCase]
  >)("[%s] %s", async (_lang, note, want) => {
    const result = await parseNoteWithLlm({ rawNote: note, dayContext: null, ctx: CTX });
    expect(result).toEqual({ status: "parsed", parsed: expected(want), modelUsed: "mock:mock-v1" });
    expect(ParsedNoteSchema.parse(mockParseNote(note))).toEqual(expected(want));
  });

  it("reads todaySoFar as context only (never adds to it)", async () => {
    const withContext = await parseNoteWithLlm({
      rawNote: "저녁 한약도 먹음",
      dayContext: sanitizeDayContext(storedLog({ hanYakDoses: 2 }), CTX),
      ctx: CTX,
    });
    const without = await parseNoteWithLlm({ rawNote: "저녁 한약도 먹음", dayContext: null, ctx: CTX });
    expect(withContext).toEqual(without);
    expect(withContext).toMatchObject({ parsed: { han_yak_count: 1, han_yak_scope: "additional" } });
  });
});

/* ------------------------------------------------------------------ */
/* Option A through mergeParsedNote (AGENTS.md contract)               */
/* ------------------------------------------------------------------ */

describe("Option A: mock extraction + mergeParsedNote", () => {
  it.each<[number, string, number]>([
    [1, "저녁 한약도 먹음", 2],
    [1, "오늘 한약 두 번 다 먹음", 2],
    [3, "took another pouch", 3],
    [2, "오늘 한약 못 먹음", 0],
  ])("stored %s + %j → %s", async (stored, note, total) => {
    const row = storedLog({ hanYakDoses: stored });
    const result = await parseNoteWithLlm({ rawNote: note, dayContext: sanitizeDayContext(row, CTX), ctx: CTX });
    if (result.status !== "parsed") throw new Error(`expected parsed, got ${result.reason}`);
    expect(mergeParsedNote(row, result.parsed).hanYakDoses).toBe(total);
  });
});

/* ------------------------------------------------------------------ */
/* Payload privacy                                                     */
/* ------------------------------------------------------------------ */

describe("parse-note payload", () => {
  it("sends only sanitized text: no clinic name, phone, or doctor name, in the note or the prior note", async () => {
    const spy = spyProvider(async () => EMPTY_PARSE);
    const rawNote = `${SYNTHETIC_CLINIC_NAME}에서 김지영 원장님 만남, Dr. Jane Roe 상담 ${SYNTHETIC_PHONE} 저녁 한약도 먹음`;
    const prior = storedLog({
      rawNote: `가상 테스트 한의원 010-1234-5678 박지민 선생님 jane@example.com`,
      bodySignals: { mood: "Dr. Kim 덕분에 안심" },
      supplementsTaken: [`${SYNTHETIC_CLINIC_NAME} tea`],
    });
    const result = await parseNoteWithLlm({ rawNote, dayContext: sanitizeDayContext(prior, CTX), ctx: CTX }, spy);
    expect(result).toEqual({ status: "parsed", parsed: EMPTY_PARSE, modelUsed: "spy:spy-1" });

    const [req] = spy.calls;
    const sent = JSON.parse(req.payload.json) as Record<string, unknown>;
    expect(findPii(sent, CTX)).toEqual([]);
    expect(Object.keys(sent)).toEqual(["note", "task", "todaySoFar"]);
    expect(sent.task).toBe("parse_note");
    for (const leak of [SYNTHETIC_CLINIC_NAME, "가상 테스트 한의원", SYNTHETIC_PHONE, "010-1234-5678", "김지영", "박지민", "Jane Roe", "jane@example.com", "Kim", "2026-12-01"]) {
      expect(req.payload.json).not.toContain(leak);
    }
    expect(sent.note).toBe("[clinic]에서 [person] 원장님 만남, Dr. [person] 상담 [phone] 저녁 한약도 먹음");
    expect(req.system).toBe(PARSE_NOTE_SYSTEM_PROMPT);
    expect(req.jsonSchema).toBe(PARSE_NOTE_JSON_SCHEMA);
    expect(req.task).toBe("parse_note");
  });

  it("uses LLM_TIMEOUT_PARSE_MS (default 12000)", async () => {
    const spy = spyProvider(async () => EMPTY_PARSE);
    await parseNoteWithLlm({ rawNote: "피곤함", dayContext: null, ctx: CTX }, spy);
    vi.stubEnv("LLM_TIMEOUT_PARSE_MS", "3000");
    await parseNoteWithLlm({ rawNote: "피곤함", dayContext: null, ctx: CTX }, spy);
    expect(spy.calls.map((c) => c.timeoutMs)).toEqual([12000, 3000]);
  });
});

/* ------------------------------------------------------------------ */
/* Fallbacks                                                           */
/* ------------------------------------------------------------------ */

describe("parseNoteWithLlm fallbacks (never throws, never echoes the note)", () => {
  const RAW = "비밀 메모 저녁 한약도 먹음 unique-marker-4821";

  async function expectFallback(provider: LlmProvider | undefined, reason: string, modelUsed = "spy:spy-1", dayContext: LlmDayContext | null = null) {
    const result = await parseNoteWithLlm({ rawNote: RAW, dayContext, ctx: CTX }, provider);
    expect(result).toEqual({ status: "fallback", reason, modelUsed });
    expect(JSON.stringify(result)).not.toContain("unique-marker-4821");
  }

  it("timeout (real AbortController wait at the minimum parse timeout)", async () => {
    vi.stubEnv("LLM_TIMEOUT_PARSE_MS", "1000");
    const hang = spyProvider(() => new Promise(() => undefined));
    const start = performance.now();
    await expectFallback(hang, "timeout");
    expect(performance.now() - start).toBeLessThan(2000);
    expect(hang.calls[0].signal.aborted).toBe(true);
  });

  it("timeout reported by the provider", async () => {
    await expectFallback(spyProvider(async () => Promise.reject(new LlmProviderError("timeout", "t"))), "timeout");
  });

  it("provider_error, even when the error message contains the note", async () => {
    await expectFallback(spyProvider(async () => Promise.reject(new Error(`failed on ${RAW}`))), "provider_error");
  });

  it("invalid_output for non-JSON text and for a schema mismatch", async () => {
    await expectFallback(spyProvider(async () => "definitely not json"), "invalid_output");
    await expectFallback(spyProvider(async () => ({ ...EMPTY_PARSE, energy_level: 7 })), "invalid_output");
    await expectFallback(spyProvider(async () => ({ han_yak_count: 1 })), "invalid_output");
  });

  it("an invalid han_yak pair member becomes null instead of failing the extraction", async () => {
    const result = await parseNoteWithLlm(
      { rawNote: RAW, dayContext: null, ctx: CTX },
      spyProvider(async () => ({ ...EMPTY_PARSE, han_yak_count: 2.5, han_yak_scope: "weekly", energy_level: 1 })),
    );
    expect(result).toMatchObject({ status: "parsed", parsed: { han_yak_count: null, han_yak_scope: null, energy_level: 1 } });
  });

  it("pii_blocked when the payload fails assertNoPii; the provider is never called", async () => {
    const spy = spyProvider(async () => EMPTY_PARSE);
    const leaky: LlmDayContext = {
      hanYakDoses: 1,
      cycleSignal: "none",
      energyLevel: null,
      bodySignals: {},
      supplementsTaken: [],
      priorNote: "call 010-9999-8888" as SanitizedText,
    };
    await expectFallback(spy, "pii_blocked", "spy:spy-1", leaky);
    expect(spy.calls).toHaveLength(0);
  });

  it("not_configured when the provider reports it or the LLM env is invalid", async () => {
    await expectFallback(spyProvider(async () => Promise.reject(new LlmProviderError("not_configured", "n"))), "not_configured");
    vi.stubEnv("LLM_TIMEOUT_PARSE_MS", "fast");
    await expectFallback(spyProvider(async () => EMPTY_PARSE), "not_configured");
    vi.stubEnv("OLLAMA_BASE_URL", "not a url");
    await expectFallback(undefined, "not_configured", "unconfigured");
  });
});
