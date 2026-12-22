/**
 * /api/parse-note LLM step (SPEC §5.1): prompt, Structured Outputs schema, and
 * the call. The route owns persistence order (raw_note first, LLM outside any
 * transaction, merge via lib/domain/noteMerge.ts on the freshly re-read row).
 *
 * parseNoteWithLlm NEVER throws. Every failure (invalid env, PII in the
 * payload, timeout, provider error, bad JSON, schema mismatch) is a
 * `{ status: "fallback", reason }`, and nothing in the result echoes the note.
 */
import { ParsedNoteSchema, type ParsedNote } from "../domain/types";
import { getLlmEnv } from "../server/env";
import {
  callLlmJson,
  defineSystemPrompt,
  getLlmProvider,
  modelLabel,
  UNCONFIGURED_MODEL_USED,
  type LlmFailureReason,
  type LlmProvider,
} from "./provider";
import { sanitizeNote, toSanitizedLlmPayload, type LlmDayContext, type SanitizedLlmPayload, type ScrubContext } from "./sanitize";

/** SPEC §5.1 system prompt (exact rules + Option A + mapping hints). */
export const PARSE_NOTE_SYSTEM_PROMPT = defineSystemPrompt(`
You parse casual Korean, English, or mixed daily health notes for a PMOS/PCOS patient taking 한약 (herbal medicine).

Input: one JSON object. "note" is today's new note (already anonymized; placeholders such as [clinic] or [person] are not health facts). "todaySoFar" is what is already logged for this date (or null).

Extract only facts explicitly stated or unmistakably implied in the note. Set unmentioned fields to null (never guess). Use cycle_signal "none" only when the note explicitly says there was no bleeding or cramping; otherwise leave it null.

You receive "Today so far" (what is already logged for this date) only as context. Never add, subtract, or total numbers yourself. For 한약, report how many pouches the note itself mentions in han_yak_count, and set han_yak_scope to "day_total" when the note states the whole day's amount ("only", "both", "none today", "두 번 다", "만") or "additional" when it adds to what was already taken ("too", "also", "another", "도", "더"). If the note does not mention 한약, set both to null.

Mapping hints:
- "아침 한약만 먹음" → han_yak_count: 1, han_yak_scope: "day_total"; "한약 두 번 다 먹음" → 2, "day_total"; "오늘 한약 못 먹음" → 0, "day_total"; "저녁 한약도 먹음" / "took evening pouch too" → 1, "additional"; "took 1 pouch" (no "only"/"too") → 1, "additional".
- "피곤함" / "exhausted" → energy_level: 1; "괜찮음" → energy_level: 2; "컨디션 좋음" → energy_level: 3.
- "아랫배 찌릿" / "pelvic twinge" → body_signals.pelvic_twinge: true, cycle_signal: "cramps" (only if cramping/pain is described; otherwise leave cycle_signal: null).
- "손발 차가움" / "수족냉증" → body_signals.cold_hands_feet: true; "아랫배 차가움" → body_signals.lower_abdomen_cold: true; "속 편함" → body_signals.digestion: "good"; "더부룩" / "소화 안됨" → body_signals.digestion: "poor", body_signals.bloating: true.
- "부정출혈" / "소량 출혈" / "spotting" → cycle_signal: "spotting".

supplements_taken lists only supplements the note says were taken today, as short names (e.g. "Inositol", "Vitamin D", "Magnesium"); use [] when none.
confidence_note is null unless something in the note was ambiguous; then one short neutral sentence without personal details.
Never diagnose, predict dates, or give advice. Respond with JSON only, matching the schema.
`);

/** SPEC §5.1 Structured Outputs schema (OpenAPI dialect: `nullable: true`). */
export const PARSE_NOTE_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    han_yak_count: { type: "integer", nullable: true, minimum: 0 },
    han_yak_scope: { type: "string", nullable: true, enum: ["day_total", "additional"] },
    cycle_signal: {
      type: "string",
      nullable: true,
      enum: ["none", "spotting", "cramps", "withdrawal_bleed", "natural_period"],
    },
    energy_level: { type: "integer", nullable: true, minimum: 1, maximum: 3 },
    body_signals: {
      type: "object",
      properties: {
        cold_hands_feet: { type: "boolean", nullable: true },
        lower_abdomen_cold: { type: "boolean", nullable: true },
        digestion: { type: "string", nullable: true, enum: ["poor", "ok", "good"] },
        sleep: { type: "string", nullable: true, enum: ["poor", "ok", "good"] },
        bloating: { type: "boolean", nullable: true },
        pelvic_twinge: { type: "boolean", nullable: true },
        acne_flare: { type: "boolean", nullable: true },
      },
    },
    supplements_taken: { type: "array", items: { type: "string" } },
    confidence_note: { type: "string", nullable: true },
  },
  required: ["body_signals", "supplements_taken"],
};

export type ParseNoteLlmResult =
  | { status: "parsed"; parsed: ParsedNote; modelUsed: string }
  | { status: "fallback"; reason: LlmFailureReason; modelUsed: string };

/**
 * Extracts structured fields from one note. `dayContext` must come from
 * sanitizeDayContext(storedRowBeforeThisNote, ctx) (null for a new day); `ctx`
 * from buildScrubContext(allUserRegimens). Timeout: LLM_TIMEOUT_PARSE_MS.
 * Payload = canonical JSON of { task: "parse_note", note: sanitizeNote(rawNote), todaySoFar }.
 * PiiLeakError (or any other payload-build failure) → fallback "pii_blocked".
 */
export async function parseNoteWithLlm(
  input: { rawNote: string; dayContext: LlmDayContext | null; ctx: ScrubContext },
  provider?: LlmProvider,
): Promise<ParseNoteLlmResult> {
  let active: LlmProvider;
  let timeoutMs: number;
  try {
    active = provider ?? getLlmProvider();
  } catch {
    return { status: "fallback", reason: "not_configured", modelUsed: UNCONFIGURED_MODEL_USED };
  }
  try {
    timeoutMs = getLlmEnv().LLM_TIMEOUT_PARSE_MS;
  } catch {
    return { status: "fallback", reason: "not_configured", modelUsed: modelLabel(active) };
  }

  let payload: SanitizedLlmPayload;
  try {
    payload = toSanitizedLlmPayload(
      { task: "parse_note", note: sanitizeNote(input.rawNote, input.ctx), todaySoFar: input.dayContext },
      input.ctx,
    );
  } catch {
    return { status: "fallback", reason: "pii_blocked", modelUsed: modelLabel(active) };
  }

  const result = await callLlmJson(
    { task: "parse_note", system: PARSE_NOTE_SYSTEM_PROMPT, payload, jsonSchema: PARSE_NOTE_JSON_SCHEMA, timeoutMs },
    ParsedNoteSchema,
    active,
  );
  return result.ok
    ? { status: "parsed", parsed: result.data, modelUsed: result.modelUsed }
    : { status: "fallback", reason: result.reason, modelUsed: result.modelUsed };
}
