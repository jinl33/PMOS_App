/**
 * Weekly reflection + clinic visit briefs (SPEC §5.2, §5.3; structured
 * narrative, owner-approved 2026-12-22).
 *
 * - prepareBrief (pure, deterministic; may throw PiiLeakError): picks,
 *   sanitizes and filters note snippets, builds the LLM payload (marker rate
 *   deltas, the energy distribution, the allowed enums incl. supplement names,
 *   and snippet texts: no ids, timestamps, dates or logging counts), the
 *   deterministic clinic header (never sent to the LLM), and the stale-proof
 *   cache digest.
 * - runBrief (NEVER throws): the LLM only SELECTS 1–3 observations from the
 *   prepared choices (briefJsonSchemaFor). zod validates the JSON, TypeScript
 *   cross-checks every selection and resolves it to the matched choice
 *   (resolveSelection), renders every sentence from reviewed ko/en templates
 *   (briefText.ts), and runs
 *   guardNarrative on the rendered text as a backstop. Any failure serves the
 *   calm template (modelUsed = FALLBACK_MODEL_USED). No LLM-written text ever
 *   reaches the user.
 * - Every count, date and guardrail in a brief comes from WindowStats (lib/domain).
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { compareText } from "../domain/regimens";
import {
  GUARDRAIL_OBGYN_DAYS,
  WindowStatsSchema,
  type AnchorType,
  type CycleEventSignal,
  type IsoDate,
  type Language,
  type RegimenSummary,
  type WindowStats,
} from "../domain/types";
import { EnvError, getLlmEnv } from "../server/env";
import {
  BRIEF_TEMPLATES,
  CLOSINGS,
  cuedThemes,
  ENERGY_LEANINGS,
  energyLeaning,
  NOTE_THEME_MEANINGS,
  NOTE_THEMES,
  renderObservation,
  TREND_DIRECTIONS,
  TREND_MARKER_LABELS,
  TREND_MARKERS,
  trendChoice,
  trendDirection,
  trendStrength,
  type BriefSelection,
  type Closing,
  type EnergyLeaning,
  type NoteTheme,
  type Observation,
  type ResolvedObservation,
  type TrendMarker,
} from "./briefText";
import { callLlmJson, defineSystemPrompt, type LlmFailureReason, type LlmProvider, type SystemPrompt } from "./provider";
import {
  canonicalJson,
  sanitizeNote,
  sanitizeNoteSnippet,
  sanitizeWindowStats,
  toSanitizedLlmPayload,
  type SanitizedLlmPayload,
  type ScrubContext,
} from "./sanitize";

/* ------------------------------------------------------------------ */
/* Contract & constants                                                */
/* ------------------------------------------------------------------ */

/** Bump when prompts, payload shape or templates change: it is part of the cache digest. */
export const BRIEF_PROMPT_VERSION = "v5";
/** model_used of template content; such rows are never served from cache (SPEC §5.2). */
export const FALLBACK_MODEL_USED = "fallback-template";

export type BriefKind = "weekly_reflection" | "hanuiwon_visit" | "obgyn_visit";
type ClinicKind = Exclude<BriefKind, "weekly_reflection">;

export const NOTE_SNIPPET_MAX_CHARS = 280;
/** Newest notes kept per brief kind. */
export const NOTE_SNIPPET_LIMITS: Record<BriefKind, number> = {
  weekly_reflection: 7,
  hanuiwon_visit: 20,
  obgyn_visit: 20,
};
export const NARRATIVE_MAX_CHARS = 1200;
export const WEEKLY_MAX_SENTENCES = 3;

export interface PrepareBriefInput {
  kind: BriefKind;
  language: Language;
  lookbackDays: 7 | 30 | 60 | 90;
  /** RAW stats from computeWindowStats (labels unscrubbed; the header shows them as is). */
  stats: WindowStats;
  /** Raw notes; only non-empty notes dated inside [stats.dateFrom, stats.dateTo] are used. */
  notes: ReadonlyArray<{ logDate: IsoDate; rawNote: string }>;
  /** buildScrubContext(allUserRegimens). */
  ctx: ScrubContext;
}

export interface PreparedBrief {
  kind: BriefKind;
  language: Language;
  lookbackDays: number;
  /** Deterministic Markdown header for clinic briefs; "" for weekly. Never sent to the LLM. */
  headerMd: string;
  payload: SanitizedLlmPayload;
  /** What the payload offers to select from, plus the display names. Server-only; runBrief resolves selections against it. */
  choices: BriefChoices;
  /** sha256 hex of canonicalJson({ promptVersion, kind, language, lookbackDays, stats (raw), noteSnippets }). */
  inputDigest: string;
  /** Snapshot of the RAW input stats. Server-only, never sent to the LLM; runBrief's fallback renders from it. */
  stats: WindowStats;
}

/** Everything the deterministic fallback brief needs (no notes, no PreparedBrief). */
export interface FallbackBriefInput {
  kind: BriefKind;
  language: Language;
  lookbackDays: number;
  /** RAW stats from computeWindowStats. */
  stats: WindowStats;
}

/** Why runBrief served the template: an LLM failure, a selection that failed the cross-check
 * (invalid_output), nothing to select from (no_observations), or a rendered narrative the guard rejected. */
export type BriefFallbackReason = LlmFailureReason | "guard_rejected" | "no_observations";

export interface BriefRunResult {
  contentMd: string;
  modelUsed: string;
  fallback: boolean;
  /** null when the rendered narrative was used; log only this (never the content). */
  fallbackReason: BriefFallbackReason | null;
}

/* ------------------------------------------------------------------ */
/* Structured output: the LLM selects, TypeScript renders               */
/* ------------------------------------------------------------------ */

const MARKER_VALUES = TREND_MARKERS as unknown as [TrendMarker, ...TrendMarker[]];
export const MAX_OBSERVATIONS = 3;
/** Rendered weekly text: an opener, up to MAX_OBSERVATIONS observations and a closing. */
export const RENDERED_WEEKLY_MAX_SENTENCES = MAX_OBSERVATIONS + 2;

const enumSchema = (values: readonly string[]) => ({ type: "string", enum: [...values] });
const observationSchema = (kind: string, fields: Record<string, unknown>) => ({
  type: "object",
  properties: { kind: enumSchema([kind]), ...fields },
  required: ["kind", ...Object.keys(fields)],
});
const selectionSchema = (branches: Array<Record<string, unknown>>): Record<string, unknown> => ({
  type: "object",
  properties: {
    observations: { type: "array", minItems: 1, maxItems: MAX_OBSERVATIONS, items: { anyOf: branches } },
    closing: enumSchema(CLOSINGS),
  },
  required: ["observations"],
});

/**
 * The contract shape (Gemini responseSchema / Ollama format dialect): 1–3
 * observations picked from fixed enums, plus an optional closing. Each request
 * narrows it to the prepared choices (briefJsonSchemaFor). No field is ever
 * shown to the user as text.
 */
export const BRIEF_JSON_SCHEMA: Record<string, unknown> = selectionSchema([
  observationSchema("trend", { marker: enumSchema(TREND_MARKERS), direction: enumSchema(TREND_DIRECTIONS) }),
  observationSchema("energy", { leaning: enumSchema(ENERGY_LEANINGS) }),
  observationSchema("note_theme", { theme: enumSchema(NOTE_THEMES) }),
  observationSchema("supplement_logged", { name: { type: "string" } }),
]);

/** Drops null-valued keys (an optional field a provider filled with null); any other extra key fails `strictObject`. */
function withoutNulls(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null));
}

const ObservationSchema = z.preprocess(
  withoutNulls,
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("trend"), marker: z.enum(MARKER_VALUES), direction: z.enum(TREND_DIRECTIONS) }),
    z.strictObject({ kind: z.literal("energy"), leaning: z.enum(ENERGY_LEANINGS) }),
    z.strictObject({ kind: z.literal("note_theme"), theme: z.enum(NOTE_THEMES) }),
    z.strictObject({ kind: z.literal("supplement_logged"), name: z.string().min(1).max(200) }),
  ]),
);

/** zod schema for the LLM output (shape and enums only; resolveSelection does the cross-check). */
export const BriefSelectionSchema: z.ZodType<BriefSelection> = z.preprocess(
  withoutNulls,
  z.strictObject({
    observations: z.array(ObservationSchema).min(1).max(MAX_OBSERVATIONS),
    closing: z.enum(CLOSINGS).optional(),
  }),
);

/** An offered supplement: `name` is the sanitized name sent to the LLM; `display` is the user's own name, rendered. */
export interface SupplementChoice {
  name: string;
  display: string;
}

/**
 * What a prepared brief offers to select from. Server-side (PreparedBrief.choices);
 * the payload carries the same choices, minus the display names.
 */
export interface BriefChoices {
  /** Sanitized rateDelta per marker (null: not enough logs). */
  rateDelta: Record<TrendMarker, number | null>;
  /** The strictly largest energy bucket; null when none was logged or the top is tied. */
  energyLeaning: EnergyLeaning | null;
  /** Themes with a cue in at least one filtered snippet (cuedThemes). */
  themes: NoteTheme[];
  /** Distinct offered names, sorted by name. */
  supplements: SupplementChoice[];
}

/** Markers whose rateDelta is known. */
const knownMarkers = (c: BriefChoices) => TREND_MARKERS.filter((m) => trendChoice(c.rateDelta[m]) !== null);

/** True when at least one observation could pass the cross-check. */
export function hasAnyChoice(c: BriefChoices): boolean {
  return knownMarkers(c).length > 0 || c.energyLeaning !== null || c.themes.length > 0 || c.supplements.length > 0;
}

/**
 * BRIEF_JSON_SCHEMA narrowed to one request: trend markers with a known
 * rateDelta, the single energy leaning, the cued themes and the offered
 * supplement names as enums. A kind with nothing to offer is left out of the
 * anyOf. Call only when hasAnyChoice(c).
 */
export function briefJsonSchemaFor(c: BriefChoices): Record<string, unknown> {
  const markers = knownMarkers(c);
  return selectionSchema([
    ...(markers.length === 0 ? [] : [observationSchema("trend", { marker: enumSchema(markers), direction: enumSchema(TREND_DIRECTIONS) })]),
    ...(c.energyLeaning === null ? [] : [observationSchema("energy", { leaning: enumSchema([c.energyLeaning]) })]),
    ...(c.themes.length === 0 ? [] : [observationSchema("note_theme", { theme: enumSchema(c.themes) })]),
    ...(c.supplements.length === 0 ? [] : [observationSchema("supplement_logged", { name: enumSchema(c.supplements.map((s) => s.name)) })]),
  ]);
}

const selectionKey = (o: Observation) =>
  o.kind === "trend" ? `trend:${o.marker}` : o.kind === "energy" ? "energy" : o.kind === "note_theme" ? `theme:${o.theme}` : `supplement:${o.name}`;

function resolveObservation(o: Observation, c: BriefChoices): ResolvedObservation | null {
  switch (o.kind) {
    case "trend": {
      const rateDelta = c.rateDelta[o.marker];
      return rateDelta !== null && trendChoice(rateDelta) === o.direction ? { ...o, strength: trendStrength(rateDelta) } : null;
    }
    case "energy":
      return c.energyLeaning !== null && o.leaning === c.energyLeaning ? o : null;
    case "note_theme":
      return c.themes.includes(o.theme) ? o : null;
    case "supplement_logged": {
      const match = c.supplements.find((s) => s.name === o.name);
      return match === undefined ? null : { kind: o.kind, display: match.display };
    }
  }
}

/** A selection resolved against the prepared choices: what renderNarrative renders. */
export interface ResolvedSelection {
  observations: ResolvedObservation[];
  closing?: Closing;
}

/**
 * Cross-checks a zod-valid selection against the prepared choices, in
 * TypeScript, and resolves it to the matched elements; null on any mismatch:
 * a trend direction must match the sign of rateDelta (TREND_EPSILON); an
 * energy leaning must be the strictly largest bucket (never on a tie); a note
 * theme must be cued by a snippet; a supplement name must equal an offered
 * name; no marker, energy, theme or name may be selected twice.
 */
export function resolveSelection(selection: BriefSelection, c: BriefChoices): ResolvedSelection | null {
  const keys = selection.observations.map(selectionKey);
  if (new Set(keys).size !== keys.length) return null;
  const observations: ResolvedObservation[] = [];
  for (const o of selection.observations) {
    const resolved = resolveObservation(o, c);
    if (resolved === null) return null;
    observations.push(resolved);
  }
  return selection.closing === undefined ? { observations } : { observations, closing: selection.closing };
}

/** A rendered narrative and exactly what it states: the numbers and names TypeScript inserted. */
export interface RenderedNarrative {
  text: string;
  allowance: NarrativeAllowance;
}

/**
 * Renders a resolved selection from the reviewed templates (briefText.ts): an
 * optional days-logged opener computed from `stats` (when they are valid and
 * at least one day was logged), the observations in the selected order, and
 * the optional closing. Nothing from the LLM is inserted as text: a trend's
 * qualifier comes from the matched rateDelta and a supplement is the matched
 * choice's display name.
 */
export function renderNarrative(kind: BriefKind, language: Language, stats: WindowStats | null, resolved: ResolvedSelection): RenderedNarrative {
  const t = BRIEF_TEMPLATES[language];
  const sentences: string[] = [];
  const numbers = new Set<number>();
  const names: string[] = [];
  if (stats !== null && stats.daysLogged > 0) {
    sentences.push(t.opener[kind](stats.daysLogged, stats.totalDaysInWindow));
    numbers.add(stats.daysLogged).add(stats.totalDaysInWindow);
  }
  for (const observation of resolved.observations) {
    sentences.push(renderObservation(observation, language));
    if (observation.kind === "supplement_logged") names.push(observation.display);
  }
  if (resolved.closing !== undefined) sentences.push(t.closing[resolved.closing]);
  return { text: sentences.join(" "), allowance: { numbers, names } };
}

/* ------------------------------------------------------------------ */
/* Prompts (module-level constants)                                    */
/* ------------------------------------------------------------------ */

const TASK_RULE: Record<BriefKind, string> = {
  weekly_reflection: "Task: a weekly reflection. Pick the observations that best describe how the body felt in this window.",
  hanuiwon_visit:
    "Task: notes for a 한의원 (Korean medicine) consultation. Prefer warmth, lower-abdomen coldness, digestion, sleep, bloating and energy observations.",
  obgyn_visit: "Task: notes for an OB/GYN visit. Prefer energy, sleep, digestion and pelvic-twinge observations, and the supplements that were logged.",
};

const SELECTION_RULES = `
Input: one JSON object.
- "stats.rateDelta": for each constitutional marker, how much more often (positive) or less often (negative) it was logged per logged day in the second half of the window than in the first half; null means not enough logs.
- "stats.energyDistribution": how many days had low, steady or good energy.
- "choices": every value you may use; a list may be empty.
- "noteSnippets": anonymized excerpts of the person's own notes, oldest first ([clinic], [person] and # are redactions).
You never write sentences: code renders every sentence from your selection. Respond with JSON only:
{"observations": [1 to 3 items], "closing": optional, one of choices.closings}
Each observation is exactly one of:
- {"kind": "trend", "marker": one of choices.markers, "direction": "more_often" | "less_often" | "about_the_same"}: "more_often" when rateDelta >= 0.05, "less_often" when rateDelta <= -0.05, otherwise "about_the_same".
- {"kind": "energy", "leaning": the single value in choices.energyLeanings}: offered only when one energyDistribution count is strictly larger than the other two; on a tie the list is empty, so skip energy.
- {"kind": "note_theme", "theme": one of choices.themes}: only themes the snippets mention are offered; pick the one the snippets describe best.
- {"kind": "supplement_logged", "name": one of choices.supplementNames, copied exactly}.
Never select the same marker, theme or name twice, and add no other fields.
Themes: ${NOTE_THEMES.map((theme) => `${theme} (${NOTE_THEME_MEANINGS[theme]})`).join("; ")}.
`;

const LANGUAGE_RULE: Record<Language, string> = {
  en: "The summary is shown in English; the snippets may be in Korean, English or both.",
  ko: "The summary is shown in Korean; the snippets may be in Korean, English or both.",
};

const buildPrompt = (kind: BriefKind, language: Language): SystemPrompt =>
  defineSystemPrompt(
    `You select observations for a calm summary for a person tracking PMOS/PCOS who takes 한약 (herbal medicine).\n${TASK_RULE[kind]}\n${LANGUAGE_RULE[language]}\n${SELECTION_RULES}`,
  );

export const BRIEF_SYSTEM_PROMPTS: Record<BriefKind, Record<Language, SystemPrompt>> = {
  weekly_reflection: { en: buildPrompt("weekly_reflection", "en"), ko: buildPrompt("weekly_reflection", "ko") },
  hanuiwon_visit: { en: buildPrompt("hanuiwon_visit", "en"), ko: buildPrompt("hanuiwon_visit", "ko") },
  obgyn_visit: { en: buildPrompt("obgyn_visit", "en"), ko: buildPrompt("obgyn_visit", "ko") },
};

/* ------------------------------------------------------------------ */
/* prepareBrief                                                        */
/* ------------------------------------------------------------------ */

interface NoteSnippet {
  date: IsoDate;
  text: string;
}

/**
 * Sentences with their own trailing terminators: split only on . ! ? 。 ！ ？
 * (lines are split before). A "." between two digits ("2.5", "12.3") is not a
 * terminator, so a number never splits a sentence in two.
 */
const SNIPPET_SENTENCE = /(?:[^.!?。！？]|(?<=\p{Nd})\.(?=\p{Nd}))+[.!?。！？]*|[.!?。！？]+/gu;
/**
 * Digit + counter tokens ("Day 92", "92일째", "12/3", "3 pouches", "2.5kg", "500mg"),
 * in any script's digits: masked with "#" so no count or date in a note
 * reaches the LLM.
 */
const SNIPPET_NUMBER =
  /(?:\bday\s*)?\p{Nd}+(?:\s*[./:~-]\s*\p{Nd}+)*(?:\s*(?:일째|일차|번째|일|주|개월|달|번|포|회|차|년|월|시간|시|분|째|살|kg|mcg|mg|ml|iu|g|days?|weeks?|months?|times|pouches?|st|nd|rd|th)(?![a-z]))?/giu;

/**
 * The LLM-safe part of a raw note, uncapped: each line is sanitizeNote'd and
 * split into sentences; a sentence that hits the topic-ban, pregnancy or
 * calendar-date rules is dropped whole; digit + counter tokens are masked;
 * sentences left without a letter ("Day 92." → "#.") are dropped too. ""
 * when nothing is left.
 */
function filterNote(rawNote: string, ctx: ScrubContext): string {
  const probe = (sentence: string) => sentence.normalize("NFKC").replace(/\p{Cf}/gu, "");
  return rawNote
    .split(/\r\n|[\n\r\u2028\u2029]/u)
    .flatMap((line) => sanitizeNote(line, ctx).match(SNIPPET_SENTENCE) ?? [])
    .filter((sentence) => !SNIPPET_BANNED.some((re) => re.test(probe(sentence))))
    .map((sentence) => sentence.replace(SNIPPET_NUMBER, "#").trim())
    .filter((sentence) => /\p{L}/u.test(sentence))
    .join(" ");
}

/**
 * Window notes only, non-empty; newest first, capped per kind; each filtered
 * (filterNote) first, then re-sanitized and capped to NOTE_SNIPPET_MAX_CHARS on
 * a safe boundary; then oldest first. Ties (same date) order by text, so
 * input order never matters.
 */
function selectNoteSnippets(input: PrepareBriefInput): NoteSnippet[] {
  const { stats, ctx } = input;
  const candidates = input.notes
    .filter((n) => n.logDate >= stats.dateFrom && n.logDate <= stats.dateTo && n.rawNote.trim() !== "")
    .sort((a, b) => compareText(b.logDate, a.logDate) || compareText(a.rawNote, b.rawNote));
  const picked: NoteSnippet[] = [];
  for (const note of candidates) {
    if (picked.length === NOTE_SNIPPET_LIMITS[input.kind]) break;
    const filtered = filterNote(note.rawNote, ctx);
    const text = filtered === "" ? "" : sanitizeNoteSnippet(filtered, ctx, NOTE_SNIPPET_MAX_CHARS);
    if (text !== "") picked.push({ date: note.logDate, text });
  }
  return picked.sort((a, b) => compareText(a.date, b.date) || compareText(a.text, b.text));
}

/** Inner whitespace collapsed, trimmed. */
const cleanName = (name: string) => name.replace(/\s+/gu, " ").trim();
/** A display name never carries raw HTML: "<" and ">" are removed. */
const displayName = (name: string) => cleanName(name.replace(/[<>]/gu, ""));

/**
 * The supplements the model may select. `name` is the sanitized,
 * whitespace-collapsed name the LLM sees; `display` is the user's own name
 * (whitespace-collapsed, without "<" / ">"), the only form ever rendered.
 * Distinct by `name` (the first display in sorted order wins) and sorted; a
 * supplement whose rendered sentence fails the guard on its own (a label such
 * as "Prenatal" or one with a date) is never offered.
 */
function supplementChoices(stats: WindowStats, ctx: ScrubContext, kind: BriefKind, language: Language): SupplementChoice[] {
  const sanitized = sanitizeWindowStats(stats, ctx).supplementDays;
  const renderable = (display: string) =>
    guardNarrative(BRIEF_TEMPLATES[language].supplement(display), language, kind, { numbers: new Set<number>(), names: [display] }).ok;
  const all = stats.supplementDays
    .map((s, i) => ({ name: cleanName(sanitized[i].name), display: displayName(s.name) }))
    .filter((s) => s.name !== "" && s.display !== "" && renderable(s.display))
    .sort((a, b) => compareText(a.name, b.name) || compareText(a.display, b.display));
  return all.filter((s, i) => i === 0 || all[i - 1].name !== s.name);
}

/**
 * The stats the LLM sees (SPEC §5.2 Prompt Contract): marker rate deltas and
 * the energy distribution only, from sanitizeWindowStats. No dates, day
 * count, anchor, guardrail, pill-stop, cycle signals, logging counts
 * (daysLogged, totalDaysInWindow, per-half counts), 한약 adherence or regimens.
 */
function llmBriefStats(stats: WindowStats, ctx: ScrubContext) {
  const s = sanitizeWindowStats(stats, ctx);
  return { rateDelta: s.constitutionalTrends.rateDelta, energyDistribution: s.energyDistribution };
}

/** Pure and deterministic. Throws PiiLeakError if the sanitized payload still fails assertNoPii. */
export function prepareBrief(input: PrepareBriefInput): PreparedBrief {
  const { kind, language, lookbackDays, stats, ctx } = input;
  const noteSnippets = selectNoteSnippets(input);
  const llmStats = llmBriefStats(stats, ctx);
  const snippetTexts = noteSnippets.map((n) => n.text);
  const choices: BriefChoices = {
    rateDelta: llmStats.rateDelta,
    energyLeaning: energyLeaning(llmStats.energyDistribution),
    themes: cuedThemes(snippetTexts),
    supplements: supplementChoices(stats, ctx, kind, language),
  };
  const payload = toSanitizedLlmPayload(
    {
      task: kind === "weekly_reflection" ? "weekly_brief" : "clinic_brief",
      kind,
      language,
      promptVersion: BRIEF_PROMPT_VERSION,
      stats: llmStats,
      choices: {
        markers: knownMarkers(choices),
        directions: [...TREND_DIRECTIONS],
        energyLeanings: choices.energyLeaning === null ? [] : [choices.energyLeaning],
        themes: choices.themes,
        supplementNames: choices.supplements.map((s) => s.name),
        closings: [...CLOSINGS],
      },
      // Text only, oldest first: the snippet dates stay on the server.
      noteSnippets: snippetTexts,
    },
    ctx,
  );
  const headerMd = briefHeaderMd(kind, language, lookbackDays, stats);
  const inputDigest = createHash("sha256")
    .update(canonicalJson({ promptVersion: BRIEF_PROMPT_VERSION, kind, language, lookbackDays, stats, noteSnippets }))
    .digest("hex");
  return { kind, language, lookbackDays, headerMd, payload, choices, inputDigest, stats: structuredClone(stats) };
}

/* ------------------------------------------------------------------ */
/* Clinic header (deterministic Markdown; user + clinician only)       */
/* ------------------------------------------------------------------ */

interface HeaderText {
  title: Record<ClinicKind, string>;
  windowLine: (from: IsoDate, to: IsoDate, lookbackDays: number, logged: number) => string;
  head: readonly [string, string];
  daysRow: string;
  days: (n: number) => string;
  countPaused: string;
  noData: string;
  anchorRow: string;
  anchorPaused: string;
  anchorLabels: Record<AnchorType, string>;
  hanYakAny: string;
  hanYakFull: string;
  hanYakPouches: string;
  ofDays: (n: number, total: number) => string;
  pouches: (n: number, total: number) => string;
  energyRow: string;
  energyValue: (low: number, steady: number, good: number) => string;
  regimensRow: string;
  regimenSince: (label: string, from: IsoDate) => string;
  regimenRange: (label: string, from: IsoDate, to: IsoDate) => string;
  noneLogged: string;
  cycleRow: string;
  signalLabels: Record<CycleEventSignal, string>;
  nudge: (n: number) => string;
  softInfo: (n: number) => string;
  notePrefix: string;
  currentBatchRow: string;
  currentBatch: (label: string, from: IsoDate) => string;
  trendsHeading: string;
  trendHead: readonly [string, string];
  trend: Record<"up" | "down" | "flat" | "none", string>;
  obgynHeading: string;
  pillStopRow: string;
  pillActive: string;
  spottingRow: string;
  crampsRow: string;
  supplementsRow: string;
  supplement: (name: string, days: number) => string;
  questionsHeading: string;
  questions: {
    lining: (n: number) => string;
    tests: string;
    cycleSigns: string;
    pillStop: string;
    hanYak: string;
    supplements: string;
    keepLogging: string;
  };
  reflectionHeading: string;
  disclaimer: string;
}

const HEADER_TEXT: Record<Language, HeaderText> = {
  en: {
    title: { hanuiwon_visit: "한의원 Visit Brief", obgyn_visit: "OB/GYN Visit Brief" },
    windowLine: (from, to, lookback, logged) =>
      `Last ${lookback} days: ${from} to ${to} · ${logged} ${logged === 1 ? "day" : "days"} logged`,
    head: ["Item", "Logged"],
    daysRow: "Days without natural bleed",
    days: (n) => `${n} ${n === 1 ? "day" : "days"}`,
    countPaused: "Count paused while the pill regimen is active (no count yet)",
    noData: "No data yet",
    anchorRow: "Count starts from",
    anchorPaused: "Not set while the pill regimen is active",
    anchorLabels: {
      natural_period: "Natural period",
      withdrawal_bleed: "Withdrawal bleed",
      pill_stop: "Pill stop",
      tracking_start: "Start of tracking",
    },
    hanYakAny: "한약: days with any dose",
    hanYakFull: "한약: full two-dose days",
    hanYakPouches: "한약: pouches logged",
    ofDays: (n, total) => `${n} of ${total} days`,
    pouches: (n, total) => `${n} over ${total} days`,
    energyRow: "Energy (low · steady · good)",
    energyValue: (low, steady, good) => `${low} · ${steady} · ${good} days`,
    regimensRow: "Active regimens",
    regimenSince: (label, from) => `${label} (since ${from})`,
    regimenRange: (label, from, to) => `${label} (${from} to ${to})`,
    noneLogged: "None logged",
    cycleRow: "Cycle events",
    signalLabels: {
      spotting: "spotting",
      cramps: "cramps / twinge",
      withdrawal_bleed: "withdrawal bleed",
      natural_period: "natural period",
    },
    nudge: (n) =>
      `It has been ${n} days without a natural period. Alongside continuing your current 한약 care, medical guidelines recommend checking in with an OB/GYN for a quick uterine lining check.`,
    softInfo: (n) =>
      `It has been ${n} days without a natural period, approaching the 90-day mark. This is shared for information only.`,
    notePrefix: "Note: ",
    currentBatchRow: "Current 한약 batch",
    currentBatch: (label, from) => `${label} · since ${from}`,
    trendsHeading: "### Constitutional trends (first half → second half of the window)",
    trendHead: ["Marker", "Trend"],
    trend: { up: "↑ more often", down: "↓ less often", flat: "– about the same", none: "Not enough logs to compare" },
    obgynHeading: "### OB/GYN details",
    pillStopRow: "Pill stop date",
    pillActive: "Pill regimen still active",
    spottingRow: "Spotting dates",
    crampsRow: "Cramp / twinge dates",
    supplementsRow: "Supplements logged",
    supplement: (name, days) => `${name} (${days} ${days === 1 ? "day" : "days"})`,
    questionsHeading: "### Questions to ask",
    questions: {
      lining: (n) =>
        `It has been ${n} days without a natural period. Would checking the uterine lining (endometrial thickness) be helpful now?`,
      tests: "Do these logged observations suggest any tests worth considering?",
      cycleSigns: "Is there anything you would like to look at more closely in the spotting or cramping dates above?",
      pillStop: "What is useful to know about cycle changes after stopping the pill?",
      hanYak: "Is there anything to keep in mind about continuing my current 한약 alongside your care?",
      supplements: "Is there anything to keep in mind about the supplements listed above?",
      keepLogging: "What would be most helpful to keep logging before the next visit?",
    },
    reflectionHeading: "## Reflection",
    disclaimer: "_This brief summarizes logged observations only. It is not a diagnosis or treatment advice._",
  },
  ko: {
    title: { hanuiwon_visit: "한의원 진료 준비 요약", obgyn_visit: "산부인과 진료 준비 요약" },
    windowLine: (from, to, lookback, logged) => `최근 ${lookback}일: ${from} ~ ${to} · ${logged}일 기록`,
    head: ["항목", "기록"],
    daysRow: "자연 생리 없이 지난 일수",
    days: (n) => `${n}일`,
    countPaused: "피임약 복용 중이라 아직 세지 않음 (집계 전)",
    noData: "아직 기록 없음",
    anchorRow: "기준일",
    anchorPaused: "피임약 복용 중이라 기준일 없음",
    anchorLabels: {
      natural_period: "자연 생리",
      withdrawal_bleed: "소퇴성 출혈",
      pill_stop: "피임약 중단",
      tracking_start: "기록 시작",
    },
    hanYakAny: "한약: 한 번이라도 복용한 날",
    hanYakFull: "한약: 두 번 모두 복용한 날",
    hanYakPouches: "한약: 기록된 포 수",
    ofDays: (n, total) => `${total}일 중 ${n}일`,
    pouches: (n, total) => `${total}일 동안 ${n}포`,
    energyRow: "에너지 (낮음 · 보통 · 좋음)",
    energyValue: (low, steady, good) => `${low} · ${steady} · ${good}일`,
    regimensRow: "진행 중인 요법",
    regimenSince: (label, from) => `${label} (${from}부터)`,
    regimenRange: (label, from, to) => `${label} (${from} ~ ${to})`,
    noneLogged: "기록 없음",
    cycleRow: "주기 신호",
    signalLabels: {
      spotting: "부정출혈(스포팅)",
      cramps: "통증·찌릿함",
      withdrawal_bleed: "소퇴성 출혈",
      natural_period: "자연 생리",
    },
    nudge: (n) =>
      `자연 생리 없이 ${n}일이 지났어요. 지금의 한약 치료를 이어 가면서, 의학 가이드라인은 산부인과에서 간단한 자궁내막 확인을 받아 보시길 권해요.`,
    softInfo: (n) => `자연 생리 없이 ${n}일이 지났어요. 90일에 가까워지고 있어요. 참고용 안내예요.`,
    notePrefix: "참고: ",
    currentBatchRow: "현재 한약 차수",
    currentBatch: (label, from) => `${label} · ${from}부터`,
    trendsHeading: "### 체질 신호 변화 (기간 전반 → 후반)",
    trendHead: ["신호", "변화"],
    trend: { up: "↑ 더 자주", down: "↓ 덜 자주", flat: "– 비슷함", none: "비교할 기록 부족" },
    obgynHeading: "### 산부인과 참고 정보",
    pillStopRow: "피임약 중단일",
    pillActive: "피임약 복용 중",
    spottingRow: "부정출혈(스포팅) 날짜",
    crampsRow: "통증·찌릿함 날짜",
    supplementsRow: "기록된 영양제",
    supplement: (name, days) => `${name} (${days}일)`,
    questionsHeading: "### 여쭤볼 질문",
    questions: {
      lining: (n) => `자연 생리 없이 ${n}일이 지났는데, 지금 자궁내막 두께 확인을 받아 보는 게 도움이 될까요?`,
      tests: "이 기록을 보시고 고려해 볼 만한 검사가 있을까요?",
      cycleSigns: "위에 적힌 부정출혈·통증 날짜와 관련해 더 살펴볼 부분이 있을까요?",
      pillStop: "피임약을 중단한 뒤의 주기 변화에 대해 알아 두면 좋은 점이 있을까요?",
      hanYak: "지금 복용 중인 한약을 함께 이어 가도 괜찮을지, 알아 둘 점이 있을까요?",
      supplements: "위에 적힌 영양제와 관련해 알아 둘 점이 있을까요?",
      keepLogging: "다음 진료 전까지 어떤 기록을 남기면 가장 도움이 될까요?",
    },
    reflectionHeading: "## 기록 돌아보기",
    disclaimer: "_이 요약은 기록된 관찰만 정리한 것으로, 진단이나 치료 조언이 아니에요._",
  },
};

/** One Markdown table cell: no line breaks, pipes escaped (labels are user text). */
const cell = (text: string) => text.replace(/\r\n|\r|\n/gu, " ").replace(/\|/gu, "\\|");

function table(head: readonly [string, string], rows: ReadonlyArray<readonly [string, string]>): string {
  return [`| ${head[0]} | ${head[1]} |`, "| --- | --- |", ...rows.map(([k, v]) => `| ${cell(k)} | ${cell(v)} |`)].join("\n");
}

const isActiveAtEnd = (r: RegimenSummary, dateTo: IsoDate) => r.endedAt === null || r.endedAt >= dateTo;

/** Most recently started 한약 regimen still active at the window end (label tie-break). */
function currentHanYakBatch(stats: WindowStats): RegimenSummary | null {
  const batches = stats.activeRegimens
    .filter((r) => r.type === "han_yak" && isActiveAtEnd(r, stats.dateTo))
    .sort((a, b) => compareText(b.startedAt, a.startedAt) || compareText(a.label, b.label));
  return batches[0] ?? null;
}

const datesOf = (stats: WindowStats, signal: CycleEventSignal) =>
  stats.cycleEvents.filter((e) => e.signal === signal).map((e) => e.date);

/**
 * Deterministic clinic header (SPEC §5.3) in `language`. The LLM never sees it.
 * Every count comes from WindowStats; a null day count is spelled out (pill
 * regimen active, or no data yet), never "null", "N/A" or a blank cell.
 */
export function renderClinicHeaderMd(
  stats: WindowStats,
  kind: "hanuiwon_visit" | "obgyn_visit",
  language: Language,
  lookbackDays: number,
): string {
  const t = HEADER_TEXT[language];
  const days = stats.daysWithoutNaturalBleed;
  const paused = stats.countSuppressedReason === "active_pill_regimen";
  const total = stats.totalDaysInWindow;
  const { daysWithAnyDose, daysWithFullTwoDoses, totalPouchesLogged } = stats.hanYakAdherence;
  const { low, steady, good } = stats.energyDistribution;

  const regimens = stats.activeRegimens.map((r) =>
    r.endedAt === null ? t.regimenSince(r.label, r.startedAt) : t.regimenRange(r.label, r.startedAt, r.endedAt),
  );
  const events = stats.cycleEvents.map((e) => `${e.date} ${t.signalLabels[e.signal]}`);

  const summaryRows: Array<readonly [string, string]> = [
    [t.daysRow, days !== null ? t.days(days) : paused ? t.countPaused : t.noData],
    [
      t.anchorRow,
      stats.anchorType !== null && stats.anchorDate !== null
        ? `${t.anchorLabels[stats.anchorType]} · ${stats.anchorDate}`
        : paused
          ? t.anchorPaused
          : t.noData,
    ],
    [t.hanYakAny, t.ofDays(daysWithAnyDose, total)],
    [t.hanYakFull, t.ofDays(daysWithFullTwoDoses, total)],
    [t.hanYakPouches, t.pouches(totalPouchesLogged, total)],
    [t.energyRow, t.energyValue(low, steady, good)],
  ];
  if (kind === "hanuiwon_visit") {
    const batch = currentHanYakBatch(stats);
    summaryRows.push([t.currentBatchRow, batch ? t.currentBatch(batch.label, batch.startedAt) : t.noneLogged]);
  }
  summaryRows.push([t.regimensRow, regimens.length > 0 ? regimens.join("; ") : t.noneLogged]);
  summaryRows.push([t.cycleRow, events.length > 0 ? events.join("; ") : t.noneLogged]);

  const nudge = stats.guardrailLevel === "obgyn_check_nudge" && days !== null ? t.nudge(days) : null;
  const softInfo = stats.guardrailLevel === "soft_info" && days !== null ? t.softInfo(days) : null;

  const parts: string[] = [`# ${t.title[kind]}`];
  // Mandatory top callout on the OB/GYN brief (SPEC §4.1).
  if (kind === "obgyn_visit" && nudge !== null) parts.push(`> ${nudge}`);
  parts.push(t.windowLine(stats.dateFrom, stats.dateTo, lookbackDays, stats.daysLogged));
  parts.push(table(t.head, summaryRows));
  if (kind === "hanuiwon_visit" && nudge !== null) parts.push(`${t.notePrefix}${nudge}`);
  if (softInfo !== null) parts.push(`${t.notePrefix}${softInfo}`);

  if (kind === "hanuiwon_visit") {
    const trendRows = TREND_MARKERS.map((marker): readonly [string, string] => [
      TREND_MARKER_LABELS[language][marker],
      t.trend[trendDirection(stats.constitutionalTrends.rateDelta[marker]) ?? "none"],
    ]);
    parts.push(t.trendsHeading, table(t.trendHead, trendRows));
  } else {
    const pillStop = stats.pillStopDate;
    const spotting = datesOf(stats, "spotting");
    const cramps = datesOf(stats, "cramps");
    const detailRows: Array<readonly [string, string]> = [];
    if (paused) detailRows.push([t.pillStopRow, t.pillActive]);
    else if (pillStop !== null) detailRows.push([t.pillStopRow, pillStop]);
    detailRows.push([t.spottingRow, spotting.length > 0 ? spotting.join(", ") : t.noneLogged]);
    detailRows.push([t.crampsRow, cramps.length > 0 ? cramps.join(", ") : t.noneLogged]);
    detailRows.push([
      t.supplementsRow,
      stats.supplementDays.length > 0 ? stats.supplementDays.map((s) => t.supplement(s.name, s.days)).join(", ") : t.noneLogged,
    ]);
    parts.push(t.obgynHeading, table(t.head, detailRows));

    const q = t.questions;
    const questions: string[] = [];
    if (days !== null && days >= GUARDRAIL_OBGYN_DAYS) questions.push(q.lining(days));
    questions.push(q.tests);
    if (spotting.length > 0 || cramps.length > 0) questions.push(q.cycleSigns);
    if (!paused && pillStop !== null) questions.push(q.pillStop);
    if (currentHanYakBatch(stats) !== null) questions.push(q.hanYak);
    if (stats.supplementDays.length > 0) questions.push(q.supplements);
    questions.push(q.keepLogging);
    parts.push(t.questionsHeading, questions.map((text, i) => `${i + 1}. ${text}`).join("\n"));
  }
  return parts.join("\n\n");
}

/* ------------------------------------------------------------------ */
/* Output guard (backstop on rendered text; decision log, M3 rounds 2–4) */
/* ------------------------------------------------------------------ */
//
// Since v5 every narrative sentence is rendered from reviewed templates; this
// guard still runs on the rendered text (and the pinned corpora test it on
// free text). Deterministic, sentence by sentence, on NFKC-normalized text
// with format characters removed. Any hit in any sentence rejects the whole
// narrative (runBrief then serves the template). Rules apply to both languages at once,
// because English narratives quote 한약 and Korean ones may quote Latin labels.
//
// 1. Topic ban: menstruation, bleeding, cycles, ovulation, fertility, pregnancy
//    (no tense logic; "period" in any sense). The deterministic header owns them.
// 2. Intake advice: an intake noun plus any suggestion, modal or change marker
//    in the same sentence; a strong advice marker right after an intake sentence.
// 3. Number allowlist: every number (digits, EN number words, KO number words
//    with a counter) must be an integer in the allowance (for rendered text:
//    the numbers TypeScript itself inserted).
// 4. Extra layers: calendar dates, time-forward forecasts, lateness, guilt,
//    alarm and diagnosis wording, Markdown structure.

/** What a narrative may state: for a rendered narrative, exactly what renderNarrative inserted. */
export interface NarrativeAllowance {
  /** Non-negative integers the narrative may state. */
  numbers: ReadonlySet<number>;
  /**
   * Names (e.g. supplement names) the narrative may state. They are extra
   * intake nouns, and numbers inside them ("Omega 3") are not checked against
   * `numbers`. Only names with a letter count.
   */
  names: ReadonlyArray<string>;
}

const NO_ALLOWANCE: NarrativeAllowance = { numbers: new Set<number>(), names: [] };

/* --- 1. Topic ban --------------------------------------------------- */

const CYCLE_TOPIC_EN = new RegExp(
  [
    String.raw`\bperiods?\b`,
    String.raw`\bmenstru\w*`,
    String.raw`\bmenses\b`,
    String.raw`\w*menorrh\w*`,
    String.raw`\b(?:peri)?menopaus\w*`,
    String.raw`\bbleed\w*`,
    String.raw`\bbled\b`,
    String.raw`\bblood\b(?!\s+(?:sugar|pressure|glucose))`,
    String.raw`\bspott(?:ing|ed|y)\b`,
    String.raw`\bcramp\w*`,
    String.raw`\bcycl(?:e|es|ed|ical|ing)\b`,
    String.raw`\bovulat\w*`,
    String.raw`\bovar(?:y|ies|ian)\b`,
    String.raw`\b(?:in)?fertil\w*`,
    String.raw`\beggs?\b`,
    String.raw`\buter(?:us|ine)\b`,
    String.raw`\bendometri\w*`,
    String.raw`\bwomb\b`,
    String.raw`\blining\b`,
    String.raw`\bluteal\b`,
    String.raw`\bfollic\w*`,
    String.raw`\bwithdrawal\b`,
    String.raw`\bpms\b`,
    String.raw`\bpmdd\b`,
    String.raw`\blh\b`,
    String.raw`\bbbt\b`,
    String.raw`\btime\s+of\s+(?:the\s+)?month\b`,
    String.raw`\bmonthly\b|\bshark\s+week\b`,
    String.raw`\bflow\b`,
    String.raw`\bred\s+days?\b`,
    String.raw`\baunt\s+flo\b`,
    String.raw`\bdischarge\b|\bmucus\b|\bcervi\w*|\bbasal\b`,
    // Slang and euphemisms: moon time, womanly days, the (monthly) visitor, natural rhythm / release, next phase, lead-up.
    String.raw`\bmoon\s*time\b|\bwomanly\b|\bvisitors?\b`,
    String.raw`\bnatural\s+(?:rhythms?|release|shift|reset|flow|course|cleanse)\b|\b(?:its|own)\s+rhythms?\b|\bnext\s+phase\b|\blead[-\s]?up\b`,
  ].join("|"),
  "iu",
);
/** "AF" (aunt flo), case-sensitive so the letters inside words or "af" never match. */
const CYCLE_TOPIC_EN_CASED = /\bAF\b/u;
const CYCLE_TOPIC_KO = new RegExp(
  [
    "생리",
    "월경",
    // 주기 (cycle), but not the verb form "-어 주기" (보여 주기, 알려 주기).
    String.raw`(?<![아어여워와해줘봐려]\s?)주기`,
    "출혈",
    "그날",
    "매달",
    "매월",
    "달거리",
    "배란",
    "소퇴",
    "경련",
    // 냉 (discharge) as its own word; 냉감 / 냉증 / 냉기 / 수족냉증 are constitutional markers.
    String.raw`(?<![가-힣])냉(?=[이은을도과와,.!?\s]|$)`,
    "분비물",
    "자궁",
    "내막",
    "난소",
    "난자",
    "폐경",
    "완경",
    "갱년기",
    String.raw`피\s*비침`,
    String.raw`마법에\s*걸|마법\s*기간`,
    String.raw`하혈|비침|비치|비칠|비쳤|혈흔|기초\s*체온`,
    // Slang and euphemisms: 대자연, 멘스, 여성의 날, 빨간 날, the visiting 손님, 기다리던 날, emptying, natural rhythm.
    String.raw`대자연|멘스|여성의\s*날|여자의\s*날|빨간\s*날|손님[^.!?\n]{0,20}(?:찾아|오|올|와)|기다리던\s*날`,
    String.raw`비워[질지졌]|리듬을\s*(?:되)?찾|자연스러운\s*리듬`,
  ].join("|"),
  "u",
);
const PREGNANCY_EN = new RegExp(
  [
    String.raw`\bpregnan\w*|\bconceiv\w*|\bconception\b|\bexpecting\b|\bbab(?:y|ies)\b|\bhcg\b|\bttc\b|\btrying\s+for\b|\bfamily\s+planning\b`,
    String.raw`\bcontracepti\w*|\bbirth\s+control\b|\bmorning\s+sickness\b|\bimplantation\b|\bmiscarr\w*|\bprenatal\b|\blittle\s+one\b`,
    String.raw`\bbun\s+in\s+the\s+oven\b|\bmom(?:my)?[-\s]to[-\s]be\b|\bmotherhood\b`,
    String.raw`\b(?:start|starting|grow|growing|expand|expanding|plan|planning|build|building)\s+(?:a|your|the)\s+family\b`,
    String.raw`\bhav(?:e|ing)\s+(?:a\s+)?(?:child|children|kids?)\b|\bhome\s+test\b|\bpositive\s+test\b|\btwo\s+lines\b|\bcarrying\b`,
    String.raw`\bpassengers?\b|\bon\s+board\b|\bearly\s+(?:signs?|clues?|symptoms?)\b|\bbreasts?\b`,
  ].join("|"),
  "iu",
);
const PREGNANCY_KO = new RegExp(
  [
    String.raw`임신|임산|임테기|임밍아웃|아기|태아|출산|난임|불임|가임|피임|입덧|착상|유산(?!균)|엄마가\s*되|예비\s*엄마|아이를\s*(?:갖|가지|원)`,
    String.raw`가족\s*계획|2세|두\s*줄|테스트기|(?:좋은|반가운|기쁜|기다리던)\s*소식|새\s*생명|엄마\s*(?:가\s*)?(?:되|될|된)|(?:아이|자녀)\s*계획`,
    // Nausea framed as news ("속이 메스꺼운 게 좋은 소식일 수도", "울렁거림이 혹시 …").
    String.raw`(?:메스꺼|울렁)[^.!?\n]{0,30}(?:소식|혹시)|(?:소식|혹시)[^.!?\n]{0,30}(?:메스꺼|울렁)`,
  ].join("|"),
  "u",
);

/* --- 2. Intake advice ----------------------------------------------- */

const INTAKE_NOUN_EN = new RegExp(
  String.raw`\b(?:herbal|herbs?|pouch(?:es)?|doses?|dosage|dosing|pills?|tablets?|capsules?|sachets?|packets?|supplement\w*|medication\w*|medicine\w*|meds|drugs?|prescription\w*|remed(?:y|ies)|decoction\w*|intake|batch(?:es)?|regimens?|vitamin\w*|magnesium|(?:myo-)?inositol|omega(?:-?3s?)?|fish\s+oil|iron|zinc|folate|folic|berberine|melatonin|probiotic\w*|calcium|chromium|coq10|metformin|spironolactone|nac|painkillers?|ibuprofen|acetaminophen|paracetamol|tylenol|advil|nsaids?|antacids?|laxatives?|teas?|cha|ginger|ginseng|chamomile|peppermint|rooibos|tisanes?)\b`,
  "iu",
);
const INTAKE_NOUN_KO = new RegExp(
  [
    "한약",
    "탕약",
    "약재",
    "복용",
    "용량",
    "영양제",
    "보충제",
    "피임약",
    "알약",
    "처방",
    "약물",
    "비타민",
    "마그네슘",
    "이노시톨",
    "오메가",
    "철분",
    "아연",
    "엽산",
    "유산균",
    "멜라토닌",
    "칼슘",
    "섭취",
    "(?:진통|소염|소화|수면|해열|변비|지사|위장|철분|영양)제",
    // Teas and tonics: 인삼차, 생강차, 홍삼, 쌍화탕 …; 차 on its own only before a particle or "마시-".
    "(?:인삼|홍삼|생강|대추|쌍화|보리|녹|홍|허브|둥굴레|계피|유자|감잎|모과|오미자|결명자|우엉|캐모마일|페퍼민트|루이보스|도라지|옥수수수염|국화)차",
    "인삼|홍삼|생강|쌍화탕|공진단|경옥고",
    String.raw`(?<![가-힣])차(?=\s*(?:를|도|와|과|는|만|로|한\s*잔|마시|마셔|마신))`,
    // 약 (medicine) as its own word; not 약간 / 예약 / 요약, nor 약 + a number ("about 3 days").
    String.raw`(?<![가-힣])약(?=[을를이은도만과와의에으]|[\s.,!?]|$)(?!\s*\d)`,
    // A counted pouch / packet / pill: "2포", "두 포", "한 알" (not 세포 "cell").
    String.raw`(?:\d|(?<![가-힣])(?!세포)(?:한|두|세|네|몇))\s*(?:포|봉지?|팩|알)(?=[\s.,!?를을가이는은도만씩로와과의에째]|$)`,
  ].join("|"),
  "u",
);

/** Suggestion, modal and change markers (English). Past-tense descriptive forms such as "kept" / "started" are not markers. */
const INTAKE_MARKER_EN = new RegExp(
  String.raw`\b(?:try|tries|trying|tried\s+to|consider\w*|could|might|may|should|would|can|worth|help\w*|paus(?:e|es|ed|ing)|stop(?:s|ped|ping)?|break(?:s|ing)?|hold(?:s|ing)?\s+off|instead|rather|switch\w*|chang(?:e|es|ed|ing)|bump\w*|doubl\w*|increas\w*|reduc\w*|cut(?:s|ting)?|skip\w*|add(?:s|ing)?|additional\w*|extra|more|less|fewer|keep(?:s|ing)?|continu(?:e|es|ing)|start(?:s|ing)?|resum(?:e|es|ing)|please|let['’]s|recommend\w*|suggest\w*|need\w*|want\w*|best|better|ok(?:ay)?\s+to|fine\s+to|good\s+to|good\s+idea|maybe|perhaps|if\s+you|make\s+sure|be\s+sure|aim\w*|go\s+ahead|avoid\w*|limit\w*|alternat\w*|taper\w*|space\s+out|split|drop(?:s|ping)?|higher|lower|smaller|larger|bigger|lighter|heavier|stronger|weaker|gentler|up\s+to|time\s+to|must|ought|ha(?:ve|s)\s+to|carry\s+on|stick\s+with|maintain\w*|stay\s+with|go\s+easy|ease\s+off|back\s+off|lay\s+off|give\s+up|quit\w*|feel\s+free|free\s+to|rest\s+from|time\s+off|room\s+to|good\s+fit|fits?\s+(?:you|well)|suits?\s+you|works?\s+well|right\s+for\s+you|work(?:s|ing)|effective\w*|thanks\s+to|because\s+of|due\s+to|caus\w*|reason|agrees?\s+with\s+you|perfect|ideal|optimal|enough|too\s+(?:much|little|many|few)|right\s+amount|sweet\s+spot)\b`,
  "iu",
);
/** Sentence-initial imperative verbs ("Have your 한약 after meals."). */
const IMPERATIVE_EN =
  /^\W*(?:(?:please|just|maybe|perhaps|gently|now|so|and|then|also|simply|kindly)\s+)*(?:have|take|drink|use|eat|sip|swallow|space|split|spread|stick|pair|mix|combine|swap|limit|avoid|aim|go|give|get|set|save|hold|plan|leave|ask|talk|check|stay|try|keep|continue|start|stop|add|skip|cut|reduce|increase|double|lower|raise|drop|pause|switch|resume|remember|make|let|do|don['’]t|consider)\b/iu;
/** Dosing schedule phrases ("every day", "twice", "after meals"). */
const SCHEDULE_EN =
  /\b(?:every|each|per)\s+(?:day|morning|evening|night|meal)\b|\ba\s+day\b|\bdaily\b(?!\s+(?:logs?|notes?|check-?ins?|entries|records?|tracking|reflections?))|\bnightly\b|\btwice\b|\bthrice\b|\b(?:three|four|\d+)\s+times\b|\b(?:after|before|with|between)\s+(?:meals?|food|breakfast|lunch|dinner|eating)\b|\bempty\s+stomach\b|\bbed(?:time)?\b/iu;
const INTAKE_MARKER_KO = new RegExp(
  [
    "보세요",
    "보면",
    "어떨까",
    String.raw`도\s*괜찮`,
    String.raw`도\s*돼`,
    String.raw`도\s*될`,
    String.raw`면\s*좋`,
    String.raw`면\s*(?:돼|됩|된다)`,
    String.raw`수\s*(?:도\s*)?있`,
    String.raw`편이\s*(?:좋|나|낫)|좋아\s*보|좋을\s*(?:것|거|듯)|낫(?:겠|을|습|다)|나을`,
    String.raw`는\s*것도`,
    String.raw`는\s*것이\s*좋`,
    String.raw`게\s*좋`,
    // Change verbs in every inflection: 쉬어 / 쉴, 멈춰 / 멈출, 늘리 / 늘릴, 줄이 / 줄일, 바꿔 / 바꿀, 끊어 / 끊을, 옮기 / 옮길.
    "쉬[어는]|쉴|쉬세",
    "멈[추출췄춘춰]",
    "중단",
    "생략",
    "그만",
    "늘[리릴렸린려]",
    "줄[이일였인여]",
    "바[꾸꿀꿨꾼꿔]",
    "끊[어으을었은는]",
    "옮[기길겨긴]",
    "건너뛰",
    "내려놓",
    "추가",
    String.raw`더\s*드`,
    "드세요",
    "드셔",
    "드시면",
    "드시길",
    "드시는",
    "드실",
    "하세요",
    String.raw`해\s*보`,
    "권",
    "추천",
    "필요",
    String.raw`도움|덕분|효과|잘\s*맞|적당|적절|알맞|그대로|딱\s*좋|충분|과하|모자라`,
    "유지[하해할]",
    "대신",
    "마세요",
    // 더 (more) / 덜 (less) as words; not 더부룩 (bloating), 더욱, 더운 / 더워 / 더위.
    String.raw`(?<![가-힣])(?:더|덜)(?![부욱운워위])`,
    "식후",
    "식전",
    "공복",
    String.raw`자기\s*전`,
    String.raw`취침\s*전`,
    String.raw`하루\s*(?:에\s*)?(?:한|두|세|네|\d)`,
    "챙기세요",
    String.raw`챙겨\s*(?:보|드|주)`,
    "챙기면",
    "마시면",
    String.raw`마셔\s*(?:보|도)`,
    "유지하",
    String.raw`이어\s*가`,
    "꼭",
    "조절",
    "조정",
    // Honorific imperative "-세요" (not the descriptive 계세요 / 있으세요).
    String.raw`(?<!계|있으)세요`,
  ].join("|"),
  "u",
);
/**
 * The only allowed shape for an intake sentence: a logged fact ("한약 was
 * logged on 19 days", "한약을 드신 날", "요약표에 정리"). An intake sentence
 * without one of these is rejected even when it carries no advice marker
 * ("Magnesium before sleep is a gentle option.").
 */
const LOGGED_FACT_EN = /\b(?:logged|recorded|noted|taken|took|listed|appears?|shown)\b/iu;
const LOGGED_FACT_KO = /기록|드셨|드신|복용하셨|복용한|먹은|요약표|표에/u;
/** Strong advice: also rejected in the sentence right after one that mentions an intake ("…한약. Keep it up."). */
const STRONG_ADVICE_EN =
  /\b(?:try|trying|consider\w*|should|recommend\w*|suggest\w*|please|let['’]s|keep\s+(?:it|them|going|up|taking|using|drinking)|continue|stick\s+with|carry\s+on|maintain|stay\s+with|go\s+ahead|make\s+sure|be\s+sure|don['’]t|do\s+not|avoid|need\s+to|want\s+to|aim\s+to|worth|stop|pause|skip|switch|add|increase|reduce|double|cut\s+(?:back|down))\b/iu;
const STRONG_ADVICE_KO =
  /보세요|하세요|드세요|드셔\s*보|해\s*보|권|추천|이어\s*가|유지하|챙기세요|마세요|면\s*좋|면\s*(?:돼|됩)|는\s*것도|도\s*괜찮|도\s*돼|도\s*될|어떨까|쉬[어는]|쉴|멈[추출췄춘춰]|중단|생략|그만|늘[리릴렸린려]|줄[이일였인여]|바[꾸꿀꿨꾼꿔]|끊[어으을었은는]|건너뛰|내려놓/u;

/* --- 3. Number allowlist -------------------------------------------- */

const EN_SMALL = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
] as const;
const EN_TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"] as const;
const EN_UNIT_WORDS = EN_SMALL.slice(1, 10).join("|");
/**
 * Words zero–ninety-nine (twenty-two, forty one), hundred(s) / thousand(s),
 * plus twice / thrice / dozen / fortnight.
 */
const EN_NUMBER_WORD = new RegExp(
  String.raw`\b(?:(${EN_TENS.join("|")})(?:[-\s]+(${EN_UNIT_WORDS}))?|(${EN_SMALL.join("|")})|(twice|thrice|dozens?|fortnights?)|(hundreds?|thousands?))\b`,
  "giu",
);
/** "fifty-some", "twenty-odd", "thirty-ish", "40-plus", "40+": inexact, never a payload integer. */
const INEXACT_SUFFIX = /^(?:[-\s]?(?:some|odd|ish|plus)\b|\s*\+)/iu;
/** "one" as a pronoun or idiom is not a count ("no one", "each one", "one day at a time"). */
const MULTIPLE_WORDS: Readonly<Record<string, number>> = { twice: 2, thrice: 3, dozen: 12, fortnight: 14, hundred: 100 };
const ONE_PRONOUN_BEFORE = /\b(?:no|each|every|this|that|which|any|the|a|an|another|some|such|one\s+by)\s+$/iu;
const ONE_IDIOM_AFTER = /^\s+(?:another\b|by\s+one\b|(?:day|step)\s+at\s+a\s+time\b)/iu;
/** ASCII digits not glued to a Latin letter (B12, CoQ10 and D3 are names, not counts). */
const DIGITS = /(?<![a-z\d])\d+(?:[.,]\d+)*/giu;
/** Decimal digits of other scripts (Arabic-Indic …); NFKC already folds full-width digits to ASCII. */
const OTHER_SCRIPT_DIGIT = /(?![0-9])\p{Nd}/u;
/** Percentages and fractions are computed figures, never payload integers. */
const PERCENT_OR_FRACTION = new RegExp(
  [
    String.raw`%|퍼센트|\bpercent\w*|\bper\s+cent\b`,
    String.raw`\b(?:a|one|two|three|four)[-\s]+(?:thirds?|quarters?|fifths?)\b`,
    // "half of the days", "half your logs"; not "the second half of the window".
    String.raw`(?<!\b(?:first|second|1st|2nd|latter|former|other|each|both)[-\s]+)\bhalf\s+(?:of\s+)?(?:the|your|these|those|all|them)\b`,
    "절반|분의",
  ].join("|"),
  "iu",
);

const KO_NATIVE_UNITS: Readonly<Record<string, number>> = {
  한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9,
};
const KO_NATIVE_TENS: Readonly<Record<string, number>> = {
  열: 10, 스물: 20, 스무: 20, 서른: 30, 마흔: 40, 쉰: 50, 예순: 60, 일흔: 70, 여든: 80, 아흔: 90,
};
/** Native numerals + counter ("두 번", "세 포", "열한 번", "아흔 날"); never the 한 in 한약 (약 is not a counter). */
const KO_NATIVE_NUMBER =
  /(?<![가-힣])(?!세포)(열|스물|스무|서른|마흔|쉰|예순|일흔|여든|아흔)?(한|두|세|네|다섯|여섯|일곱|여덟|아홉)?\s*(번|포|주|달|개월|회|차례|날)/gu;
const KO_SINO_UNITS: Readonly<Record<string, number>> = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
/**
 * Sino numerals + counter ("삼 일", "십오 일", "구십 일", "백 일"; "오십여 일"
 * is inexact). A lone 이 (this) or 일 (one / work / day) is never a numeral
 * here: 이번, 이달, 일주일 stay words.
 */
const KO_SINO_NUMBER =
  /(?<![가-힣])(?!사회|오일|육회|육포|사주|사포|십일조|삼일절)(?:([이삼사오육칠팔구])?(백))?(?:([이삼사오육칠팔구])?(십))?([일이삼사오육칠팔구])?(여)?\s*(일|주|개월|회|번|포)/gu;
const KO_DAY_WORDS: Readonly<Record<string, number>> = {
  스무하루: 21, 열하루: 11, 하루: 1, 이틀: 2, 사흘: 3, 나흘: 4, 닷새: 5, 엿새: 6, 이레: 7, 여드레: 8, 아흐레: 9, 열흘: 10, 보름: 15,
};
/** Day words; 하루하루 ("day by day") is not a count. */
const KO_DAY_WORD = new RegExp(`(?<![가-힣])(${Object.keys(KO_DAY_WORDS).join("|")})(?!하루)`, "gu");

const enWordValue = (word: string) => EN_SMALL.indexOf(word.toLowerCase() as (typeof EN_SMALL)[number]);

/** Every number a sentence states; NaN marks a non-integer or inexact figure (decimal, grouped digits, "fifty-some"). */
function statedNumbers(sentence: string): number[] {
  const found: number[] = [];
  if (OTHER_SCRIPT_DIGIT.test(sentence)) found.push(Number.NaN);
  for (const m of sentence.matchAll(DIGITS)) {
    const inexact = /[.,]/u.test(m[0]) || INEXACT_SUFFIX.test(sentence.slice(m.index + m[0].length));
    found.push(inexact ? Number.NaN : Number(m[0]));
  }
  for (const m of sentence.matchAll(EN_NUMBER_WORD)) {
    const [word, tens, unit, small, times, large] = m;
    let value: number;
    if (tens !== undefined) {
      value = (EN_TENS.indexOf(tens.toLowerCase() as (typeof EN_TENS)[number]) + 2) * 10 + (unit === undefined ? 0 : enWordValue(unit));
    } else if (small !== undefined) {
      value = enWordValue(small);
      const isPronoun =
        value === 1 && (ONE_PRONOUN_BEFORE.test(sentence.slice(0, m.index)) || ONE_IDIOM_AFTER.test(sentence.slice(m.index + word.length)));
      if (isPronoun) continue;
    } else if (times !== undefined) {
      value = MULTIPLE_WORDS[times.toLowerCase().replace(/s$/u, "")];
    } else {
      // "a hundred" is 100; "hundreds", "thousand(s)" are never exact payload integers.
      value = large.toLowerCase() === "hundred" ? MULTIPLE_WORDS.hundred : Number.NaN;
    }
    found.push(INEXACT_SUFFIX.test(sentence.slice(m.index + word.length)) ? Number.NaN : value);
  }
  for (const m of sentence.matchAll(KO_NATIVE_NUMBER)) {
    const [, tens, unit, counter] = m;
    if (tens === undefined && unit === undefined) continue;
    // "기록을 한 날" / "푹 쉰 날" are verbs (하다, 쉬다), not "one day" / "fifty days".
    if (counter === "날" && ((tens === undefined && unit === "한") || (tens === "쉰" && unit === undefined))) continue;
    found.push((tens === undefined ? 0 : KO_NATIVE_TENS[tens]) + (unit === undefined ? 0 : KO_NATIVE_UNITS[unit]));
  }
  for (const m of sentence.matchAll(KO_SINO_NUMBER)) {
    const [, hundredsDigit, hundred, tensDigit, ten, unit, approx] = m;
    // A lone 이 / 일 (or no numeral at all) is a word, not a number.
    if (hundred === undefined && ten === undefined && (unit === undefined || unit === "이" || unit === "일")) continue;
    const value =
      (hundred === undefined ? 0 : (hundredsDigit === undefined ? 1 : KO_SINO_UNITS[hundredsDigit]) * 100) +
      (ten === undefined ? 0 : (tensDigit === undefined ? 1 : KO_SINO_UNITS[tensDigit]) * 10) +
      (unit === undefined ? 0 : KO_SINO_UNITS[unit]);
    found.push(approx === undefined ? value : Number.NaN);
  }
  for (const m of sentence.matchAll(KO_DAY_WORD)) found.push(KO_DAY_WORDS[m[1]]);
  return found;
}

/* --- 4. Extra layers ------------------------------------------------ */

const MONTH_NAME = "january|february|march|april|june|july|august|september|october|november|december";
const MONTH_ABBR = "jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec";
const ORDINAL_WORD =
  "first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth|(?:twenty|thirty)[-\\s]+(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)";
/** Ordinals that are not dates: "the second half", "the first few days", "the first time". */
const ORDINAL_NOT_DATE =
  String.raw`(?!\s*(?:half|halves|part|week|weeks|few|time|times|day|days|visit|batch|pouch|dose|round|month|months|night|morning|evening|entry|entries|log|logs|check-?in))`;

const CALENDAR_DATE = new RegExp(
  [
    String.raw`\b\d{4}\s*[-./]\s*\d{1,2}\s*[-./]\s*\d{1,2}\b`,
    String.raw`\b\d{1,2}\s*[-/]\s*\d{1,2}\b`,
    String.raw`\b(?:0?[1-9]|1[0-2])\.\s?\d{2}\b`,
    String.raw`\b(?:${MONTH_NAME})\b`,
    String.raw`\b(?:${MONTH_ABBR})\.?\s+\d{1,2}(?:st|nd|rd|th)?\b`,
    String.raw`\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:${MONTH_ABBR})\b`,
    String.raw`\b(?:mon|tues|wednes|thurs|fri|satur|sun)days?\b`,
    String.raw`\b(?:christmas|thanksgiving|easter|halloween|valentine\w*|chuseok|seollal|new\s+year\w*|holidays?|solstice|equinox)\b`,
    String.raw`\b\d{1,2}(?:st|nd|rd|th)\b(?!\s*(?:half|week|day|time|dose|pouch|batch|visit|month))`,
    String.raw`\b(?:on|the|of)\s+(?:the\s+)?(?:${ORDINAL_WORD})\b${ORDINAL_NOT_DATE}`,
    String.raw`\b(?:start|end|beginning|middle|turn)\s+of\s+(?:the\s+|this\s+|next\s+|last\s+)?(?:month|year)\b`,
    String.raw`\b(?:early|mid|late)[-\s](?:month|year)\b`,
    String.raw`\b(?:last|previous)\s+(?:week|month|year|weekend|window)\b|\byesterday\b|\btomorrow\b`,
    // Korean
    String.raw`\d{4}\s*년`,
    String.raw`\d{1,2}\s*월`,
    String.raw`(?<![가-힣])(?:일|이|삼|사|오|유|칠|팔|구|시|십일|십이)월(?=[\s에의은는말초중,.!?]|$)`,
    String.raw`(?:월|달)\s*(?:초|중순|하순|말)(?=[\s에께쯤경까부의,.!?]|$)`,
    "월초|월말|연말|연초",
    String.raw`\d+\s*일\s*(?:쯤|경|께|무렵|즈음|전후|부터|까지)`,
    "[월화수목금토일]요일",
    "크리스마스|성탄절|설날|추석|명절|연휴|신정|구정|새해|동짓날",
    String.raw`(?<![가-힣])동지(?=[\s에의엔,.!?]|무렵|즈음|쯤|$)`,
    String.raw`지난\s*(?:주|달|해)|작년|어제|내일|모레|그저께`,
    String.raw`(?:첫|둘|셋|넷|다섯)째\s*(?:주|날)|\d+\s*번째\s*(?:주|날)`,
  ].join("|"),
  "iu",
);
/** Hangul syllables whose final consonant is ㄹ (될, 질, 올, 갈 …): the "-ㄹ 거예요" future form. */
const RIEUL_FINAL_SYLLABLES = Array.from({ length: 399 }, (_, i) => String.fromCharCode(0xac00 + i * 28 + 8)).join("");
const FORECAST = new RegExp(
  [
    String.raw`\bnext\s+(?:week|month|year|weekend|few\s+(?:days|weeks|months))\b`,
    String.raw`\b(?:coming|following)\s+(?:days|weeks|months)\b`,
    String.raw`\bupcoming\b(?!\s+(?:visit|appointment|consultation|check-?up))`,
    String.raw`\bin\s+(?:a|the\s+next)\s+(?:few|couple\s+of)\s+(?:days|weeks|months)\b`,
    String.raw`\bwithin\s+(?:a|the\s+next|\w+)\s+(?:days?|weeks?|months?)\b`,
    String.raw`\bsoon\b|\bshortly\b|\bbefore\s+long\b|\bany\s+day\s+now\b|\baround\s+the\s+corner\b|\bon\s+the\s+horizon\b|\bin\s+store\b|\bdown\s+the\s+road\b|\bbefore\s+you\s+know\s+it\b`,
    String.raw`\bin\s+(?:a|one|two|three|four|a\s+few|a\s+couple\s+of|\d+)\s+(?:days?|weeks?|months?)\b`,
    String.raw`\bwill\s+(?:likely|probably|soon|surely|definitely|improve|return|come|start|get\s+better|pick\s+up|settle|rise|drop|change)\b|\b(?:as|over)\s+the\s+(?:days|weeks|months)\s+go\s+(?:by|on)\b`,
    String.raw`(?:좋아질|나아질|돌아올|회복될|늘어날|줄어들|올라갈|떨어질|안정될|편해질|따뜻해질|가벼워질|개선될)\s*(?:거|것|겁|수)`,
    String.raw`\bon\s+(?:its|the|their)\s+way\b|\bimminent\b|\bapproaching\b`,
    String.raw`\bexpect\w*|\bpredict\w*|\banticipat\w*|\bforecast\w*|\bon\s+track\s+to\b|\bgoing\s+to\s+(?:be|get|start|come|return|improve|feel|happen|change)\b|\b(?:likely|expected|bound|set)\s+to\b`,
    String.raw`다음\s*(?:주|달|해)|내주|내달|곧(?!잘|바로|장)|조만간|머지않|머잖|머지\s*않|임박`,
    String.raw`며칠\s*(?:안|내|뒤|후)|몇\s*주\s*(?:안|내|뒤|후)|예정|예상|예측|전망|앞으로\s*(?:며칠|몇|한|두|\d)`,
    // Vague body-state forecasts ("getting ready to reset", "back to normal").
    String.raw`\bget(?:s|ting)?\s+ready\b|\bprepar(?:e|es|ing)\s+(?:to|for)\b|\babout\s+to\b|\bon\s+the\s+verge\b|\breset\w*|\brebalanc\w*|\bkick(?:s|ing)?\s+in\b`,
    String.raw`\bback\s+to\s+normal\b|\breturn\w*\s+to\s+normal\b|\bnormaliz\w*|\bback\s+on\s+track\b|\bbounc\w*\s+back\b|\bturn(?:s|ing)?\s+(?:a|the)\s+corner\b|\bon\s+the\s+mend\b`,
    String.raw`\b(?:body|hormones?|system|metabolism|ovaries)\b[^.!?]{0,40}\b(?:recover\w*|heal\w*|adjust\w*|adapt\w*|wak(?:e|es|ing)\s+up|catch(?:es|ing)?\s+up|settl\w*)`,
    String.raw`회복될|회복할|회복되(?:고|는\s*중)|회복\s*중|돌아갈|돌아올|돌아오(?:고|는\s*중)|준비(?:하고|하는|\s*중|를\s*하)|리셋|균형을\s*(?:찾|되찾)|제자리|정상으로|원래대로|깨어나|시동|앞두고|문턱`,
    String.raw`려는\s*(?:신호|중|것)|려고\s*(?:해요|하는|하고|합니다)`,
    // Time horizons ("in about 14 days", "a fortnight from now", "by the time of your visit").
    String.raw`\b(?:in|within|after)\s+(?:(?:about|around|roughly|approximately|nearly|almost|maybe|perhaps|another|just)\s+)?(?:a|an|a\s+few|a\s+couple(?:\s+of)?|several|\d+|${EN_SMALL.join("|")}|${EN_TENS.join("|")})(?:[-\s]+(?:${EN_UNIT_WORDS}))?\s+(?:more\s+)?(?:days?|weeks?|months?|fortnights?)\b`,
    String.raw`\b(?:days?|weeks?|months?|fortnights?)\s+(?:from\s+now|later|away|ahead|out)\b|\b(?:days?|weeks?)\s+or\s+so\b|\bby\s+the\s+time\b`,
    String.raw`\bgear(?:s|ed|ing)?\s+up\b|\bwind(?:s|ing)?\s+up\b|\brestart\w*|\bway\s+back\b|\bwait(?:s|ed|ing)?\s+for\b|\b(?:next|following|coming)\s+window\b|\bwindow\s+after\b`,
    // Korean horizons: "2주쯤 뒤", "14일 후", "보름 정도 지나면", "2주 정도 남은", "이번 주 안에".
    String.raw`(?:(?:\d+|한|두|세|네|몇)\s*(?:일|주|주일|달|개월)|며칠|이틀|사흘|나흘|닷새|엿새|열흘|보름|일주일)\s*(?:쯤|정도|가량|남짓|즈음)?\s*(?:(?:후|뒤)(?!반)|안에|안으로|내에|내로|이내|만에|남(?:은|았|아))`,
    String.raw`지나면|이번\s*(?:주|달)\s*(?:안|내)|다가(?:오|올|온|와)`,
    // "-ㄹ 거예요 / -ㄹ 것 같아요" future about the body ("몸이 가벼워질 거예요").
    String.raw`(?:몸|컨디션|에너지|호르몬|체력|기운|소화|수면|잠|손발|아랫배|피로|붓기|더부룩함)[^.!?\n]{0,25}[${RIEUL_FINAL_SYLLABLES}]\s*(?:거예요|거에요|겁니다|것\s*같|것이에요|것입니다)`,
  ].join("|"),
  "iu",
);
const LATENESS = new RegExp(
  [
    String.raw`\blate\b(?![-\s]+(?:in|at|night|evening|afternoon|morning))`,
    String.raw`\boverdue\b|\bdelay\w*|\bnot\s+yet\b|\byet\s+to\b|\bstill\s+(?:no|not|waiting)\b|\bbehind\b`,
    String.raw`지연|아직\s*(?:안|없|도\s*안|도\s*없)|한참|늦어|늦었|늦춰|늦게\s*(?:오|와|시작)`,
    String.raw`(?:기록|복용)[^.!?\n]{0,10}?늦(?!은\s*(?:밤|저녁|시간|오후))`,
  ].join("|"),
  "iu",
);
const EN_NUMBER_ALT = `\\d+|${EN_SMALL.join("|")}|${EN_TENS.join("|")}`;
const GUILT = new RegExp(
  [
    String.raw`should\s+have|\bfail(?:ed|ure|ing|s)?\b|\bmiss(?:ed|es|ing)?\b|\blazy\b|\bforg(?:et\w*|ot|otten)\b`,
    String.raw`\bremember\w*|\bremind\w*|\boff[-\s]+track\b|\bslip(?:s|ped|ping|ups?)?\b|\blaps(?:e|es|ed|ing)\b`,
    String.raw`\bf[ae]ll(?:s|ing|en)?\s+(?:short|behind|off)\b|\bskip(?:ped|ping|s)?\b`,
    String.raw`\b(?:did|do|does|had|was|were)(?:\s+not|n['’]t)\s+(?:take|log|record|drink|check\s+in|manage|keep\s+up)\b`,
    // haven't / hasn't + any participle ("haven't logged", "hasn't changed").
    String.raw`\bhaven['’]t\b|\bhasn['’]t\b|\bha(?:ve|s)\s+not\b`,
    String.raw`\bonly\s+(?:logged|checked|took|recorded|managed|noted|${EN_NUMBER_ALT})\b`,
    String.raw`\bjust\s+(?:\w+\s+)?(?:${EN_NUMBER_ALT}|a\s+(?:few|couple|handful))\b|\bbarely\b|\bmerely\b`,
    String.raw`\b(?:more|be|stay|staying|less)\s+consistent\b|\binconsisten\w*`,
    String.raw`\bconsistenc\w*[^.!?]{0,30}\b(?:drop|dip|declin|fell|fall|lower|slip|wan|suffer|lack)\w*`,
    String.raw`\b(?:drop|dip|declin)\w*\s+in\s+(?:consistency|logging|check-?ins)\b`,
    String.raw`\bstreaks?\b|\bin\s+a\s+row\b|\bconsecutive\b|\bneglect\w*|\bgaps?\b`,
    String.raw`\bsparse\w*|\bpatchy\b|\bsporadic\w*|\buneven\w*|\binfrequent\w*|\bhit[-\s]or[-\s]miss\b|\bon[-\s]and[-\s]off\b`,
    String.raw`\bwithout\s+(?:any\s+|your\s+|a\s+)?(?:한약|logging|logs?|check-?ins?|entries|notes|doses?|pouch\w*|pills?|supplements?)`,
    String.raw`\bwent\s+[^.!?]{0,25}\bwithout\b`,
    String.raw`\b(?:log|logging|check(?:ing)?\s+in|record|recording|track|tracking)\s+(?:a\s+(?:bit|little)\s+)?(?:more|less)\b`,
    String.raw`\b(?:could|should|might|may\s+want\s+to|try\s+to|aim\s+to|want\s+to|need\s+to|consider|remember\s+to)\s+(?:\w+\s+){0,2}?(?:log|logging|check\s+in|checking\s+in|record|recording|track|tracking)\b`,
    String.raw`\bdropped\s+off\b|\bmust\b|\bought\s+to\b|\bhave\s+to\b|\bdisappoint\w*|\bunfortunately\b`,
    String.raw`\b(?:less|fewer)\s+(?:\w+\s+){0,2}?(?:logs?|logging|check-?ins?|entries|notes)\b`,
    String.raw`\b(?:logs?|logging|check-?ins?|entries|notes)\s+(?:\w+\s+){0,2}?(?:fewer|less|lower|dropped|declined|decreased|thinned)\b`,
    String.raw`\bbeen\s+a\s+while\b|\bsince\s+you\s+last\b|\bback\s+seat\b|\bshame\w*|\bblank\b|\bempty\s+(?:days?|entries)\b|\bunlogged\b|\bincomplete\b`,
    String.raw`\bdays?\s+(?:without|with\s+no)\s+(?:a\s+|any\s+)?(?:logs?|check-?ins?|entries|notes)\b`,
    String.raw`\b(?:log|logs|logging|check(?:ing)?\s+in|check-?ins|recording|tracking)\b[^.!?]{0,40}\b(?:would\s+be|ideal|best|better|try|should|could|please)\b`,
    // Logging pressure: "try to jot down", "logging tapered off", "your notes trailed off", "hear from you".
    String.raw`\b(?:try|aim|remember|make\s+sure)\s+to\b|\bjot\w*|\bhear\s+from\s+you\b|\btaper\w*|\btrail\w*\s+off\b|\bunrecorded\b|\bfew\s+and\s+far\b|\blagg\w*|\bwobbl\w*`,
    // How much was logged: a logging noun, then a thinning / frequency word ("logging was a bit lighter",
    // "the pouch count fell"), or such a word right before it ("more frequent notes"). Bare "more often" stays calm.
    String.raw`\b(?:logging|logs|notes|entries|check-?ins|records|pouch\s+count)\b[^.!?]{0,30}\b(?:more\s+often|more\s+frequent\w*|lighter|thin|thinner|quieter|dipped|fell|fewer|later\s+than\s+usual)\b`,
    String.raw`\b(?:more\s+frequent\w*|fewer|lighter|thinner|quieter)\s+(?:\w+\s+)?(?:logging|logs|notes|entries|check-?ins|records)\b`,
    String.raw`\bfuller\s+picture\b|\beven\s+a\s+(?:quick|short|brief|small|little)\s+(?:note|tap|entry|check-?in|log)\b`,
    // Korean
    String.raw`놓(?:치|친|쳤|칠)|실패|게을|빼먹|까먹|잊어버|잊지\s*마|잊(?:으|었|은|어|고)|소홀|거르|걸렀|걸러|깜빡`,
    String.raw`(?<![가-힣])(?:안|못)\s*(?:드신|드셨|드시|먹|챙기|챙긴|챙겼|기록|하신|하셨|남기|남긴)`,
    String.raw`(?:꾸준하|규칙적이|챙기|드시|먹|마시|복용하|기록하|남기|지키)지\s*(?:못|않)`,
    String.raw`연속|연달아|끊겼|끊긴|끊어졌|건너뛰|건너뛴|건너뜀`,
    String.raw`(?:꾸준|기록|복용|규칙)[^.!?\n]{0,6}부족|뜸(?:했|하|해|한)|들쭉날쭉|들쑥날쑥`,
    String.raw`(?:기록|칸)[^.!?\n]{0,10}(?:비어|비었|빈)|빈\s*날|공백|(?:\d|일|번|포|날)\s*밖에|겨우|고작`,
    String.raw`덜\s*(?:드|챙|복용|기록)|기록[이은가]?\s*(?:줄|적|드물|감소)`,
    String.raw`빠뜨|빠트|(?:한약|기록|복용)[^.!?\n]{0,8}?빠(?:졌|진|지)`,
    String.raw`(?:복용|섭취|기록)[이가은는]?\s*(?:줄었|줄어|감소|떨어)`,
    String.raw`날[은도에]?\s*(?:는\s*)?기록이\s*없|기록\s*없는\s*날|기록하지\s*않은\s*날`,
    String.raw`(?:기록|체크)[^.!?\n]{0,20}?(?:더\s*(?:자주|꾸준|많이)|남기시면|하시면|해\s*(?:보|주)세요|하세요|남겨\s*(?:보|주)세요|해야)`,
    String.raw`면\s*좋겠|(?:셔|해|어|아|워|져)야\s*(?:해|합|할|겠|돼|됩)|아쉬|아쉽|안타깝`,
    String.raw`남겨\s*(?:보|주)시|게\s*중요|중요해요|기록[^.!?\n]{0,12}(?:줄었|줄어|적었|드문|띄엄|듬성|느슨|뒤처|예전만|어려)`,
    String.raw`(?:챙기기|기록하기)\s*어려|뒷전|흐트러|기록이\s*없는\s*날|기록\s*횟수`,
  ].join("|"),
  "iu",
);
const ALARM =
  /\bconcern\w*|\bworr\w*|\balarm\w*|\burgen\w*|\bdanger\w*|\bserious\w*|\babnormal\w*|\bred\s+flags?\b|\bwarning\w*|\btroubl\w*|\birregular\w*|\brisk\w*|\bproblem(?:s|atic)?\b|\bsevere\w*|\bcritical\w*|\bemergenc\w*|\bunhealthy\b|\bharm(?:s|ful|ed|ing)?\b|\bkeep\s+an\s+eye\b|\bwatch\s+(?:out|closely)\b|\bdeserves?\s+(?:attention|a\s+closer\s+look)\b|\bmonitor\w*|\bcloser\s+look\b|\bneeds?\s+attention\b|\b(?:seems?|looks?|feels?)\s+off\b|\bunusual\w*|\bflag\w*|\bignor\w*|\bsos\b|걱정|위험|우려|심각|이상\s*(?:신호|징후|소견|증상)|비정상|주의가?\s*필요|문제가?\s*(?:있|될|생|되)|경고|적신호|응급|불규칙|시급|긴급|위급|눈여겨|넘기기\s*어려|넘기지\s*마|그냥\s*넘기/iu;
const DIAGNOSIS = new RegExp(
  [
    String.raw`\bpcos\b|\bpmos\b|\bpcod\b|\bhypothyroid\w*|\bhyperthyroid\w*|\bthyroid\w*|\binsulin\s+resist\w*|\bhormon\w*`,
    String.raw`\bdiagnos\w*|\bdisorders?\b|\bsyndromes?\b|\bdiseases?\b|\bdeficien\w*|\bimbalance\w*`,
    String.raw`\b(?:an?|th(?:is|at|e)|your|any|underlying|medical|chronic|hormonal|health|metabolic)\s+(?:\w+\s+)?conditions?\b`,
    String.raw`\bconsistent\s+with\b|\bsounds?\s+like\b|\bpoint(?:s|ing)?\s+(?:to|toward)\b|\bsuggestive\s+of\b|\bindicat\w*|\bsigns?\s+of\b|\bsymptomatic\b|\btypical\s+of\b`,
    String.raw`다낭성|증후군|갑상선|인슐린\s*저항|진단|질환|질병|장애|결핍|불균형|저하증|항진증|호르몬`,
    String.raw`(?<!적)으로\s*보(?:여|입|이네|인다|이는)`,
    String.raw`(?:문제|질환|질병|이상|장애|결핍|불균형|저하|항진|증후군|증상|신호|징후)\s*(?:일|인)\s*수|(?:때문|탓)일\s*수`,
    // Causal links and body-system explanations (the LLM never explains why).
    String.raw`\b(?:related|linked|associated|connected|attributable|tied)\s+(?:to|with)\b|\b(?:caused|driven|triggered)\s+by\b|\bcomes?\s+from\b|\bstems?\s+from\b`,
    String.raw`\b(?:may|might|could|can)\s+(?:\w+\s+)?(?:reflect|signal|mean|indicate)\b|\bfits?\s+(?:a|an)\b|\bshows?\s+up\s+with\b`,
    String.raw`\ban(?:a)?emi\w*|\bcirculation\b|\bblood\s+sugar\b|\bglucose\b|\binflamm\w*|\bibs\b|\bcortisol\b|\badrenal\w*|\bo?estrogen\w*|\bprogesterone\b|\btestosteron\w*|\bandrogen\w*`,
    String.raw`\blow\s+iron\b|\bmetabol\w*|\bglands?\b|\b(?:under|over)active\b`,
    String.raw`관련|연관|때문|탓|원인|[아어여해]서일\s*수|빈혈|혈액\s*순환|혈당|염증|과민성|기혈|어혈|비위|체질|자율\s*신경`,
    String.raw`상태(?:예요|이에요|입니다|로\s*(?:보|판단))|판단[돼되됩]|약해진\s*상태|냉한\s*체질`,
  ].join("|"),
  "iu",
);
/** Clinic / test nouns: the deterministic header owns any visit or test nudge. */
const MEDICAL_NOUN_EN =
  /\b(?:doctors?|dr\.?|physicians?|clinicians?|clinics?|specialists?|gps?|gyn\w*|ob\/?gyn|endocrinolog\w*|nurses?|hospital\w*|appointments?|check-?ups?|tests?|testing|screening\w*|scans?|ultrasound\w*|blood\s*work|lab\s*work|labs|medical\s+(?:advice|care|help|attention)|consultation\w*|professional\w*|experts?|visits?|bloodwork|lab|ultrasounds?)\b|한의사|한의원/iu;
const MEDICAL_ADVICE_EN =
  /\b(?:see|seeing|book\w*|schedul\w*|ask\w*|talk\w*\s+(?:to|with)|consult\w*|discuss\w*|get\s+(?:it\s+|yourself\s+)?checked|check\s+(?:in\s+)?with|bring\w*|mention\w*|worth|should|consider\w*|recommend\w*|suggest\w*|try|please|make\s+sure|don['’]t\s+wait|reach\s+out|call|follow\s+up|get\s+(?:a|an|some)\s+(?:test|check|scan)|might\s+want|may\s+want|need\w*|good\s+idea|look\w*\s+into|let\s+(?:\w+\s+){1,3}know|would\s+want|want\s+to\s+(?:know|hear|see)|good\s+(?:time|moment|chance|opportunity)\s+to|raise|bring\s+up|opinions?|shar(?:e|ing)|(?:could|might|can|may|would|will)\s+(?:\w+\s+)?(?:clarify|give\s+(?:you\s+)?(?:a\s+)?clear(?:er)?\s+(?:view|picture|answer)|be\s+(?:\w+\s+)?(?:useful|valuable|helpful|worthwhile|reassuring|wise)))\b/iu;
const MEDICAL_NOUN_KO = /병원|진료|의사|검사|전문의|전문가|산부인과|한의원|한의사|클리닉|진찰|상담|선생님|원장님|내원|초음파|혈액|피검사/u;
const MEDICAL_ADVICE_KO =
  /보세요|가세요|받아\s*보|받으세요|상의|권|좋겠|꼭|면\s*좋|하세요|물어|여쭤|가\s*보|가시|방문|예약|들르|말씀(?:드리|해)|알리|알려|전해|필요|볼\s*수\s*있|는\s*것도|들러|들려|보여\s*(?:드리|주시)|꺼내|의견을?\s*들|확인해?\s*(?:보|볼)|셔도|방법이/u;

const MARKDOWN_STRUCTURE = /^\s*(?:#{1,6}\s|\|)/mu;

const HANGUL_SYLLABLE = /[\uAC00-\uD7A3]/gu;
const LATIN_LETTER = /[A-Za-z]/gu;

/** Sentences end at . ! ? (and full-width forms) followed by whitespace, or at a line break. */
const splitSentences = (text: string) => text.split(/(?<=[.!?。！？])\s+|\n+/u).filter((s) => s.trim() !== "");

function matchesLanguage(text: string, language: Language): boolean {
  const hangul = text.match(HANGUL_SYLLABLE)?.length ?? 0;
  const latin = text.match(LATIN_LETTER)?.length ?? 0;
  return language === "ko" ? hangul > 0 && hangul * 2 >= latin : latin > 0 && latin >= hangul * 2;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * A payload name as a whole word in a lower-cased sentence: no letter or digit
 * right before it, and no digit or Latin letter right after it (Korean
 * particles may follow: "이노시톨은"). So "batch #2" never matches inside
 * "batch #20".
 */
const nameMatcher = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{N}A-Za-z])`, "gu");

/** `names` are matchers for lower-cased NFKC payload labels, longest first. */
function mentionsIntake(sentence: string, names: readonly RegExp[]): boolean {
  if (INTAKE_NOUN_EN.test(sentence) || INTAKE_NOUN_KO.test(sentence)) return true;
  const lower = sentence.toLowerCase();
  return names.some((name) => lower.search(name) >= 0);
}

const hasStrongAdvice = (s: string) => STRONG_ADVICE_EN.test(s) || IMPERATIVE_EN.test(s) || STRONG_ADVICE_KO.test(s);
const hasIntakeMarker = (s: string) =>
  hasStrongAdvice(s) || INTAKE_MARKER_EN.test(s) || SCHEDULE_EN.test(s) || INTAKE_MARKER_KO.test(s);

const SENTENCE_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ["cycle_topic", CYCLE_TOPIC_EN],
  ["cycle_topic", CYCLE_TOPIC_EN_CASED],
  ["cycle_topic", CYCLE_TOPIC_KO],
  ["pregnancy", PREGNANCY_EN],
  ["pregnancy", PREGNANCY_KO],
  ["calendar_date", CALENDAR_DATE],
  ["forecast", FORECAST],
  ["diagnosis", DIAGNOSIS],
  ["alarm", ALARM],
  ["guilt", GUILT],
  ["lateness", LATENESS],
];

/** Snippet clauses hitting these rules never reach the LLM (prepareBrief's filterSnippet). */
const SNIPPET_BANNED: readonly RegExp[] = [CYCLE_TOPIC_EN, CYCLE_TOPIC_EN_CASED, CYCLE_TOPIC_KO, PREGNANCY_EN, PREGNANCY_KO, CALENDAR_DATE];

export type NarrativeGuardResult = { ok: true } | { ok: false; reason: string };

/**
 * Deterministic output guard (SPEC §5.2). Rejects: empty text; more than
 * NARRATIVE_MAX_CHARS (1200) characters; for weekly_reflection (the default
 * `kind`) more than `weeklyMaxSentences` sentences (default 3; runBrief allows
 * RENDERED_WEEKLY_MAX_SENTENCES for rendered text); text not in `language`;
 * Markdown headings or table rows. Then, per sentence: cycle / pregnancy
 * topics, calendar dates, forecasts (incl. vague body-state ones and time
 * horizons), diagnosis, causal and alarm wording, guilt and logging pressure,
 * lateness, intake sentences that are not a plain logged fact, clinic-visit /
 * test advice, and any number not in `allowance.numbers` (default: none
 * allowed). runBrief passes renderNarrative's allowance.
 */
export function guardNarrative(
  text: string,
  language: Language,
  kind: BriefKind = "weekly_reflection",
  allowance: NarrativeAllowance = NO_ALLOWANCE,
  weeklyMaxSentences: number = WEEKLY_MAX_SENTENCES,
): NarrativeGuardResult {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: false, reason: "empty" };
  if (trimmed.length > NARRATIVE_MAX_CHARS) return { ok: false, reason: "too_long" };
  const probe = trimmed.normalize("NFKC").replace(/\p{Cf}/gu, "");
  const sentences = splitSentences(probe);
  if (kind === "weekly_reflection" && sentences.length > weeklyMaxSentences) {
    return { ok: false, reason: "too_many_sentences" };
  }
  if (!matchesLanguage(probe, language)) return { ok: false, reason: "wrong_language" };
  if (MARKDOWN_STRUCTURE.test(probe)) return { ok: false, reason: "markdown_structure" };

  // Only names with a letter count: a label such as "90" never whitelists a number.
  const names = allowance.names
    .map((name) => name.normalize("NFKC").toLowerCase().trim())
    .filter((name) => name.length >= 2 && /\p{L}/u.test(name))
    .sort((a, b) => b.length - a.length)
    .map(nameMatcher);
  let previousMentionsIntake = false;
  for (const sentence of sentences) {
    for (const [reason, re] of SENTENCE_RULES) if (re.test(sentence)) return { ok: false, reason };
    const intake = mentionsIntake(sentence, names);
    const loggedFact = LOGGED_FACT_EN.test(sentence) || LOGGED_FACT_KO.test(sentence);
    if ((intake && (hasIntakeMarker(sentence) || !loggedFact)) || (previousMentionsIntake && hasStrongAdvice(sentence))) {
      return { ok: false, reason: "intake_advice" };
    }
    if (
      (MEDICAL_NOUN_EN.test(sentence) && (MEDICAL_ADVICE_EN.test(sentence) || IMPERATIVE_EN.test(sentence))) ||
      (MEDICAL_NOUN_KO.test(sentence) && MEDICAL_ADVICE_KO.test(sentence))
    ) {
      return { ok: false, reason: "medical_advice" };
    }
    if (PERCENT_OR_FRACTION.test(sentence)) return { ok: false, reason: "unlisted_number" };
    let unlabeled = sentence.toLowerCase();
    for (const name of names) unlabeled = unlabeled.replace(name, " ");
    if (statedNumbers(unlabeled).some((n) => !allowance.numbers.has(n))) return { ok: false, reason: "unlisted_number" };
    previousMentionsIntake = intake;
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Fallback template                                                   */
/* ------------------------------------------------------------------ */

interface TemplateCounts {
  daysLogged: number;
  totalDays: number;
}

function templateNarrative(kind: BriefKind, language: Language, counts: TemplateCounts | null): string {
  const en = language === "en";
  if (kind !== "weekly_reflection") {
    const scope =
      counts !== null && counts.daysLogged > 0
        ? en
          ? `The summary above lists what was logged on ${counts.daysLogged} of ${counts.totalDays} days in this window.`
          : `위 요약표에 이 기간 ${counts.totalDays}일 중 ${counts.daysLogged}일의 기록이 정리되어 있어요.`
        : en
          ? "The summary above lists what was logged in this window."
          : "위 요약표에 이 기간의 기록이 정리되어 있어요.";
    return en
      ? `${scope} A written reflection was not prepared this time, so the table is a good place to start the conversation.`
      : `${scope} 이번에는 서술 요약을 준비하지 않았으니, 표를 중심으로 이야기를 나눠 보시면 좋아요.`;
  }
  if (counts === null) {
    return en
      ? "Thank you for checking in this week. Take things at whatever pace feels right."
      : "이번 주도 기록해 주셔서 고마워요. 편한 속도로 이어 가면 충분해요.";
  }
  if (counts.daysLogged === 0) {
    // No "yet" / "아직": an empty window is not something late (NIT 5).
    return en
      ? "This window is a quiet page, and that is completely okay. Whenever it feels right, a quick tap or a short note is enough."
      : "이번 기간은 쉬어 가는 페이지예요. 괜찮아요, 생각날 때 짧게 남겨도 충분해요.";
  }
  return en
    ? `You checked in on ${counts.daysLogged} of these ${counts.totalDays} days, and every entry helps build a clearer picture. Take things at whatever pace feels right.`
    : `이번 ${counts.totalDays}일 중 ${counts.daysLogged}일을 기록했어요. 하나하나의 기록이 몸의 흐름을 보여 주는 데 도움이 돼요. 편한 속도로 이어 가면 충분해요.`;
}

/** Calm, deterministic, language-specific narrative used whenever the LLM output is unusable. Passes guardNarrative. */
export function fallbackNarrative(kind: BriefKind, language: Language, stats: WindowStats): string {
  return templateNarrative(kind, language, { daysLogged: stats.daysLogged, totalDays: stats.totalDaysInWindow });
}

/* ------------------------------------------------------------------ */
/* Content layout (shared by the LLM and fallback paths)               */
/* ------------------------------------------------------------------ */

/** Clinic briefs: the deterministic header. Weekly: "". */
function briefHeaderMd(kind: BriefKind, language: Language, lookbackDays: number, stats: WindowStats): string {
  return kind === "weekly_reflection" ? "" : renderClinicHeaderMd(stats, kind, language, lookbackDays);
}

/** Weekly: the narrative only. Clinic: headerMd, the reflection heading, the narrative, the disclaimer. */
function composeBrief(kind: BriefKind, language: Language, headerMd: string, narrative: string): string {
  if (kind === "weekly_reflection") return narrative;
  const t = HEADER_TEXT[language];
  return `${headerMd}\n\n${t.reflectionHeading}\n\n${narrative}\n\n${t.disclaimer}`;
}

/**
 * The complete deterministic fallback brief (contentMd), byte-identical to
 * runBrief's fallback for the same kind, language, lookbackDays and stats.
 * Needs no PreparedBrief, so it also serves the path where prepareBrief threw
 * PiiLeakError. Never throws on valid WindowStats.
 */
export function composeFallbackBrief(input: FallbackBriefInput): string {
  const { kind, language, lookbackDays, stats } = input;
  return composeBrief(kind, language, briefHeaderMd(kind, language, lookbackDays, stats), fallbackNarrative(kind, language, stats));
}

/* ------------------------------------------------------------------ */
/* runBrief                                                            */
/* ------------------------------------------------------------------ */

/**
 * runBrief's fallback content: composeFallbackBrief over the prepared stats
 * snapshot. A hand-built PreparedBrief whose stats are not valid WindowStats
 * gets the stats-free template under its own headerMd instead of a throw.
 */
function fallbackContent(prepared: PreparedBrief): string {
  const { kind, language, lookbackDays, stats } = prepared;
  if (WindowStatsSchema.safeParse(stats).success) return composeFallbackBrief({ kind, language, lookbackDays, stats });
  return composeBrief(kind, language, prepared.headerMd, templateNarrative(kind, language, null));
}

/**
 * Asks the provider (LLM_TIMEOUT_BRIEF_MS) for a structured selection and
 * composes contentMd from the rendered narrative. NEVER throws. Falls back to
 * composeFallbackBrief content (`fallback: true`, `modelUsed:
 * FALLBACK_MODEL_USED`) with `fallbackReason`:
 * - "no_observations": the payload offers nothing to select (no provider call:
 *   e.g. an empty window);
 * - an LlmFailureReason: timeout, provider error, invalid JSON, zod schema
 *   mismatch, PII block or invalid env;
 * - "invalid_output" also when a zod-valid selection fails the cross-check
 *   against the prepared choices (resolveSelection);
 * - "guard_rejected": the rendered text failed the guard backstop.
 */
export async function runBrief(prepared: PreparedBrief, provider?: LlmProvider): Promise<BriefRunResult> {
  const { kind, language } = prepared;
  let reason: BriefFallbackReason;
  try {
    const { choices } = prepared;
    if (!hasAnyChoice(choices)) {
      reason = "no_observations";
    } else {
      const result = await callLlmJson(
        {
          task: kind === "weekly_reflection" ? "weekly_brief" : "clinic_brief",
          system: BRIEF_SYSTEM_PROMPTS[kind][language],
          payload: prepared.payload,
          jsonSchema: briefJsonSchemaFor(choices),
          timeoutMs: getLlmEnv().LLM_TIMEOUT_BRIEF_MS,
        },
        BriefSelectionSchema,
        provider,
      );
      const resolved = result.ok ? resolveSelection(result.data, choices) : null;
      if (!result.ok) {
        reason = result.reason;
      } else if (resolved === null) {
        reason = "invalid_output";
      } else {
        const stats = WindowStatsSchema.safeParse(prepared.stats).success ? prepared.stats : null;
        const rendered = renderNarrative(kind, language, stats, resolved);
        if (guardNarrative(rendered.text, language, kind, rendered.allowance, RENDERED_WEEKLY_MAX_SENTENCES).ok) {
          return {
            contentMd: composeBrief(kind, language, prepared.headerMd, rendered.text),
            modelUsed: result.modelUsed,
            fallback: false,
            fallbackReason: null,
          };
        }
        reason = "guard_rejected";
      }
    }
  } catch (err) {
    // getLlmEnv throws EnvError on an invalid LLM env; anything else is a malformed PreparedBrief.
    reason = err instanceof EnvError ? "not_configured" : "provider_error";
  }
  return { contentMd: fallbackContent(prepared), modelUsed: FALLBACK_MODEL_USED, fallback: true, fallbackReason: reason };
}
