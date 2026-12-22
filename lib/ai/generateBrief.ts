/**
 * Weekly reflection + clinic visit briefs (SPEC §5.2, §5.3).
 *
 * - prepareBrief (pure, deterministic; may throw PiiLeakError): picks and
 *   sanitizes note snippets, builds the LLM payload (sanitized WindowStats +
 *   snippets, no ids/timestamps), the deterministic clinic header (never sent
 *   to the LLM), and the stale-proof cache digest.
 * - runBrief (NEVER throws): calls the provider with LLM_TIMEOUT_BRIEF_MS,
 *   guards the narrative, and falls back to a calm template
 *   (modelUsed = FALLBACK_MODEL_USED) on any failure or rejection.
 * - Every count, date and guardrail in a brief comes from WindowStats
 *   (lib/domain); the LLM only writes the short narrative.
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
import { TREND_MARKER_LABELS, TREND_MARKERS, trendDirection } from "./briefText";
import { callLlmJson, defineSystemPrompt, type LlmFailureReason, type LlmProvider, type SystemPrompt } from "./provider";
import {
  canonicalJson,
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
export const BRIEF_PROMPT_VERSION = "v2";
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

/** Why runBrief served the template: an LLM failure, or a narrative the output guard rejected. */
export type BriefFallbackReason = LlmFailureReason | "guard_rejected";

export interface BriefRunResult {
  contentMd: string;
  modelUsed: string;
  fallback: boolean;
  /** null when the LLM narrative was used; log only this (never the content). */
  fallbackReason: BriefFallbackReason | null;
}

/** Structured output for every brief: one narrative string. */
export const BRIEF_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: { narrative: { type: "string" } },
  required: ["narrative"],
};
const BriefOutputSchema = z.object({ narrative: z.string() });

/* ------------------------------------------------------------------ */
/* Prompts (module-level constants)                                    */
/* ------------------------------------------------------------------ */

const COMMON_RULES = `
Input: one JSON object. "stats" is a deterministic summary computed in code (logging counts, 한약 adherence, energy, constitutional trends, cycle signals without dates, supplements, regimens), "window" is the date range, and "noteSnippets" are anonymized excerpts of the person's own daily notes (oldest first).
Rules:
- Summarize logged observations only, in a calm, warm, non-judgmental voice.
- Never diagnose or name a condition the person might have.
- Never write any date: no calendar dates, no month/day numbers such as 12/25, no ordinals such as "the 15th".
- Never predict or speculate about a period, bleed, cycle, menstruation or ovulation: nothing about it coming back, returning, resuming, starting soon, or being expected.
- Never call a period or bleed "late" or "overdue".
- Never mention pregnancy, pregnancy tests or conception.
- Never give dose or intake instructions: no amounts, no pouches or times per day, no advice to take, add, try, increase, reduce, skip or stop any medicine, 한약 or supplement.
- No guilt or pressure: never "missed", "skipped", "failed", "forgot", "only logged", "should have", "be more consistent", streaks or consecutive days; any amount of logging is fine.
- No alarming words such as "concerning", "worrying", "urgent" or "dangerous".
- Never count days, compute averages, or state numbers that are not in stats. Do not mention the days-without-natural-bleed count or any guideline note; they are shown separately.
- Describe trends only with stats.constitutionalTrends.rateDelta (positive = more often in the second half, negative = less often, null = not enough logs). Never use the raw delta.
- Placeholders such as [clinic] or [person] are redactions; never mention them.
- Plain sentences only: no headings, tables, bullet lists or disclaimers.
- Respond with JSON only: {"narrative": "<text>"}.
한국어 규칙 (the same rules for Korean output):
- 날짜를 쓰지 마세요 (예: 12월 25일, 12/25, 12월 말).
- 생리·월경·배란을 예측하지 마세요: '돌아올 것 같아요', '곧 시작될 수 있어요', '올 수도 있어요' 같은 표현 금지.
- 생리가 '늦어지고 있어요', '늦었어요' 같은 표현을 쓰지 마세요.
- 임신, 임신 테스트, 임테기를 언급하지 마세요.
- 복용 지시를 하지 마세요: '드셔 보세요', '추가해 보세요', '하루 세 번', '한 포 더' 같은 표현 금지.
- 죄책감을 주는 표현 금지: '거르신 날', '깜빡하신 날', '못 드신 날', '놓치신 날', '연속 기록'.
- '걱정', '위험' 같은 불안을 주는 말을 쓰지 마세요.
`;

const LANGUAGE_RULE: Record<Language, string> = {
  en: "Write the narrative in English.",
  ko: "Write the narrative in Korean (한국어), in a warm, polite 해요체 tone.",
};

const TASK_RULE: Record<BriefKind, string> = {
  weekly_reflection:
    "Task: a weekly reflection. Write 2–3 calm, supportive sentences (never more than 3) noting subtle shifts, e.g. in energy, warmth, digestion, or consistency.",
  hanuiwon_visit:
    "Task: a narrative for a 3-minute 한의원 (Korean medicine) consultation that tunes the next herbal batch. Write 3–5 sentences, under 900 characters, about 한약 consistency, cold hands/feet (수족냉증), lower-abdomen coldness (아랫배 냉감), digestion, sleep depth, bloating, fatigue, and any early pelvic or spotting cues described in the logs.",
  obgyn_visit:
    "Task: a narrative for an OB/GYN visit. Write 3–5 sentences, under 900 characters, about energy and metabolic notes, spotting or cramping as logged, and concurrent supplements or herbal regimens at a high level (labels only).",
};

const buildPrompt = (kind: BriefKind, language: Language): SystemPrompt =>
  defineSystemPrompt(
    `You write short, calm summaries for a person tracking PMOS/PCOS who takes 한약 (herbal medicine).\n${TASK_RULE[kind]}\n${LANGUAGE_RULE[language]}\n${COMMON_RULES}`,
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
 * Window notes only, non-empty; newest first, capped per kind; each
 * sanitizeNote'd and cut to NOTE_SNIPPET_MAX_CHARS on a safe boundary; then
 * oldest first. Ties (same date) order by text, so input order never matters.
 */
function selectNoteSnippets(input: PrepareBriefInput): NoteSnippet[] {
  const { stats, ctx } = input;
  const candidates = input.notes
    .filter((n) => n.logDate >= stats.dateFrom && n.logDate <= stats.dateTo && n.rawNote.trim() !== "")
    .sort((a, b) => compareText(b.logDate, a.logDate) || compareText(a.rawNote, b.rawNote));
  const picked: NoteSnippet[] = [];
  for (const note of candidates) {
    if (picked.length === NOTE_SNIPPET_LIMITS[input.kind]) break;
    const text = sanitizeNoteSnippet(note.rawNote, ctx, NOTE_SNIPPET_MAX_CHARS);
    if (text !== "") picked.push({ date: note.logDate, text });
  }
  return picked.sort((a, b) => compareText(a.date, b.date) || compareText(a.text, b.text));
}

/**
 * The stats the LLM sees (an allowlist over sanitizeWindowStats). Everything
 * the deterministic header owns is left out: the days-without-natural-bleed
 * count, anchor type/date, guardrail level, suppression reason and the
 * pill-stop date. Cycle events lose their dates (signals only, oldest first).
 */
function llmBriefStats(stats: WindowStats, ctx: ScrubContext) {
  const s = sanitizeWindowStats(stats, ctx);
  return {
    dateFrom: s.dateFrom,
    dateTo: s.dateTo,
    totalDaysInWindow: s.totalDaysInWindow,
    daysLogged: s.daysLogged,
    hanYakAdherence: s.hanYakAdherence,
    energyDistribution: s.energyDistribution,
    cycleSignals: s.cycleEvents.map((e) => e.signal),
    constitutionalTrends: s.constitutionalTrends,
    supplementDays: s.supplementDays,
    activeRegimens: s.activeRegimens,
    regimenChanges: s.regimenChanges,
  };
}

/** Pure and deterministic. Throws PiiLeakError if the sanitized payload still fails assertNoPii. */
export function prepareBrief(input: PrepareBriefInput): PreparedBrief {
  const { kind, language, lookbackDays, stats, ctx } = input;
  const noteSnippets = selectNoteSnippets(input);
  const payload = toSanitizedLlmPayload(
    {
      task: kind === "weekly_reflection" ? "weekly_brief" : "clinic_brief",
      kind,
      language,
      promptVersion: BRIEF_PROMPT_VERSION,
      window: { dateFrom: stats.dateFrom, dateTo: stats.dateTo, totalDays: stats.totalDaysInWindow },
      stats: llmBriefStats(stats, ctx),
      noteSnippets,
    },
    ctx,
  );
  const headerMd = briefHeaderMd(kind, language, lookbackDays, stats);
  const inputDigest = createHash("sha256")
    .update(canonicalJson({ promptVersion: BRIEF_PROMPT_VERSION, kind, language, lookbackDays, stats, noteSnippets }))
    .digest("hex");
  return { kind, language, lookbackDays, headerMd, payload, inputDigest, stats: structuredClone(stats) };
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
    softInfo: (n) => `자연 생리 없이 ${n}일째로, 90일에 가까워지고 있어요. 참고용 안내예요.`,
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
/* Output guard                                                        */
/* ------------------------------------------------------------------ */

const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

/** No sentence break in between, at most ~40 characters apart. */
const NEAR = String.raw`[^.!?。！？\n]{0,40}?`;

/** Period / bleed / cycle words, and future or possibility words (forecast = both in one sentence). */
const CYCLE_EN = String.raw`\b(?:periods?|bleed(?:s|ing)?|cycles?|menstrua\w*|menses)\b`;
const FUTURE_EN = String.raw`(?:\b(?:will|would|could|might|may|should|shall|likely|probably|possibly|soon|expect\w*|anticipat\w*|predict\w*|return\w*|restart\w*|resum\w*|due(?!\s+to)|come\s+back|comes\s+back|coming\s+back|start(?:s|ing)?\s+again|on\s+(?:its|the)\s+way)\b|\w['’]ll\b)`;
const CYCLE_KO = "(?:생리|월경)";
const FUTURE_KO = String.raw`(?:돌아오|돌아올|찾아오|찾아올|올\s*(?:것|거|수|듯|지|까)|오겠|할\s*(?:것|거|듯)|하겠|시작될|시작할|시작되겠|시작하겠|다시\s*시작|곧|예정|머지않)`;

/** Dose nouns, advice lead-ins and dose verbs (English). */
const DOSE_NOUN = String.raw`(?:\b(?:pouch(?:es)?|doses?|dosage|pills?|tablets?|capsules?|sachets?|packets?)\b|한약)`;
const ADVICE_LEAD = String.raw`\b(?:should|could|can|consider|try|trying|recommend\w*|suggest\w*|keep|continue|start|begin|please|maybe|perhaps|need\s+to|aim\s+to|make\s+sure\s+to|remember\s+to|might\s+want\s+to)\b`;
const DOSE_VERB = String.raw`\b(?:tak(?:e|es|ing)|add(?:s|ing)?|increas\w*|reduc\w*|decreas\w*|doubl\w*|halv\w*|stop\w*|skip\w*|adjust\w*|chang\w*|lower\w*|rais\w*|switch\w*|cut\w*)\b`;
const IMPERATIVE_DOSE_VERB = String.raw`\b(?:take|add|increase|reduce|decrease|double|halve|stop|skip|adjust|change|lower|raise|switch|cut)\b`;

/** [reason, pattern]: any match rejects the narrative (checked on NFKC-normalized text). */
const GUARD_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  /* Dates: ISO-like, Korean, month names, numeric month/day, ordinals ("the 15th"). */
  [
    "calendar_date",
    /\b\d{4}\s*[-./]\s*\d{1,2}\s*[-./]\s*\d{1,2}\b|\d{4}\s*년\s*\d{1,2}\s*월|\d{1,2}\s*월\s*(?:\d{1,2}\s*일|초|중순|하순|말)|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/u,
  ],
  [
    "calendar_date",
    new RegExp(`\\b(?:${MONTH})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MONTH})\\b`, "iu"),
  ],
  ["calendar_date", /\b\d{1,2}(?:st|nd|rd|th)\b(?!\s*(?:half|week|day|time|dose|pouch|batch|visit|month))/iu],
  /* Forecasts: a cycle word and a future/possibility word in the same sentence; ovulation in any form. */
  ["cycle_forecast", new RegExp(`${CYCLE_EN}${NEAR}${FUTURE_EN}|${FUTURE_EN}${NEAR}${CYCLE_EN}|next\\s+period|ovulat`, "iu")],
  ["cycle_forecast", new RegExp(`${CYCLE_KO}${NEAR}${FUTURE_KO}|${FUTURE_KO}${NEAR}${CYCLE_KO}|배란`, "u")],
  ["pregnancy", /pregnan\w*|\bconceiv\w*|\bconception\b|임신|임테기/iu],
  /* Dose or intake instructions. */
  [
    "dosage_advice",
    new RegExp(
      [
        `${ADVICE_LEAD}\\s+(?:\\S+\\s+){0,2}?${DOSE_VERB}${NEAR}${DOSE_NOUN}`,
        `(?:^|[.!?]\\s+)${IMPERATIVE_DOSE_VERB}${NEAR}${DOSE_NOUN}`,
        `\\b(?:increas|decreas|reduc|rais|doubl|halv|stop|skip|adjust|chang)\\w*\\s+(?:your|the|this|that|a|an|one|current)\\s+(?:\\S+\\s+){0,2}?(?:doses?|dosage|pouch(?:es)?|medications?|medicines?|pills?|한약)`,
        `\\btak(?:e|ing)\\s+(?:more|fewer|less|extra)\\s+(?:\\S+\\s+)?(?:doses?|pouch(?:es)?|pills?|한약)`,
        `\\b(?:\\d+|one|two|three|four|another|extra)\\s+(?:more\\s+)?(?:pouch(?:es)?|doses?|pills?|tablets?|capsules?)\\s+(?:(?:a|per|each|every)\\s+(?:day|night|morning|evening)|daily|nightly)\\b`,
        `\\b(?:once|twice|three\\s+times|\\d+\\s+times)\\s+(?:a|per)\\s+day\\b`,
        `\\badd(?:ing)?\\s+(?:one|another|a|an|\\d+)\\s+more\\b`,
        `\\b(?:one|two|an?)\\s+(?:more|extra)\\s+(?:pouch(?:es)?|doses?|pills?)\\b`,
      ].join("|"),
      "imu",
    ),
  ],
  [
    "dosage_advice",
    /(?:용량|복용량)[을를]?\s*(?:늘|줄|조절|바꾸)|복용[을를]?\s*(?:중단|중지|멈추|끊)|끊으세요|끊어\s*보세요|그만\s*(?:드세요|드시|복용)|(?:한약|약)[을를]?\s*(?:더|덜|줄여|늘려)\s*(?:드세요|드시|복용하)|드셔\s*(?:보|주)|드세요|드시길|드시는\s*(?:게|것이)|복용하세요|복용해\s*(?:보|주)|복용하시길|복용하시는\s*(?:게|것이)|추가해\s*(?:보|주)|추가하세요|추가하시|늘려\s*(?:보|주)|줄여\s*(?:보|주)|늘리세요|줄이세요|챙겨\s*드|(?:한|두|세|네|\d+)\s*(?:포|봉|팩|알|정|번)\s*(?:씩\s*)?더\s*(?:드|복용|추가|챙)/u,
  ],
  [
    "diagnosis",
    /\byou\s+(?:have|may\s+have|might\s+have|probably\s+have|likely\s+have|are\s+suffering\s+from)\s+(?:pcos|pmos|pcod|endometriosis|amenorrh\w*|hypothyroid\w*|insulin\s+resistance|an?\s+(?:\w+\s+)?(?:condition|disorder|disease|syndrome|imbalance))|\bdiagnos(?:ed|is)\s+(?:with|of)\b|진단/iu,
  ],
  /* Guilt, pressure, "late", streaks. */
  [
    "guilt",
    /should\s+have|\bfail(?:ed|ure|ing|s)?\b|\bmiss(?:ed|es|ing)?\b|\blazy\b|\bforg(?:et\w*|ot|otten)\b|\bremember\w*|\bremind\w*|\boff[-\s]+track\b|\bslip(?:s|ped|ping|ups?)?\b|\blaps(?:e|es|ed|ing)\b|\bf[ae]ll(?:s|ing|en)?\s+(?:short|behind)\b|\blate\b(?![-\s]+(?:in|at|night|evening|afternoon|morning))|\boverdue\b|\bbehind\b|\bskip(?:ped|ping|s)?\b|\b(?:did|do|does|have|has|had|was|were)(?:\s+not|n['’]t)\s+(?:take|log|record|drink|check\s+in|manage|keep\s+up)\b|\bonly\s+(?:logged|checked|took|recorded|managed|noted)\b|\b(?:more|be|stay|staying|less)\s+consistent\b|\binconsisten\w*|\bstreaks?\b|\bin\s+a\s+row\b|\bconsecutive\b/iu,
  ],
  [
    "guilt",
    /놓(?:치|친|쳤|칠)|실패|게을|빼먹|까먹|잊어버|잊지\s*마|잊(?:으셨|으신|으시|었)|소홀|늦어|늦었|늦춰|(?:생리|월경|주기|기록|복용)[^.!?\n]{0,10}?늦|거르|걸렀|걸러|깜빡|(?<![가-힣])(?:안|못)\s*(?:드신|드셨|드시|먹|챙기|챙긴|챙겼|기록)|연속|끊겼|끊긴|끊어졌/u,
  ],
  ["alarm", /\bconcern\w*|\bworr\w*|\balarm\w*|\burgen\w*|\bdanger\w*|걱정|위험|우려|심각/iu],
  ["markdown_structure", /^\s*(?:#{1,6}\s|\|)/mu],
];

const HANGUL_SYLLABLE = /[\uAC00-\uD7A3]/gu;
const LATIN_LETTER = /[A-Za-z]/gu;

/** Sentences end at . ! ? (and full-width forms) followed by whitespace, or at a line break. */
const countSentences = (text: string) =>
  text.split(/(?<=[.!?。！？])\s+|\n+/u).filter((s) => s.trim() !== "").length;

function matchesLanguage(text: string, language: Language): boolean {
  const hangul = text.match(HANGUL_SYLLABLE)?.length ?? 0;
  const latin = text.match(LATIN_LETTER)?.length ?? 0;
  return language === "ko" ? hangul > 0 && hangul * 2 >= latin : latin > 0 && latin >= hangul * 2;
}

export type NarrativeGuardResult = { ok: true } | { ok: false; reason: string };

/**
 * Deterministic output guard (SPEC §5.2). Rejects: empty text; more than
 * NARRATIVE_MAX_CHARS (1200) characters; for weekly_reflection (the default
 * `kind`) more than 3 sentences; text not in `language`; Markdown headings or
 * table rows (the narrative must not imitate the deterministic header);
 * calendar dates or period/ovulation forecasts; dosage-change advice;
 * diagnosis claims; guilt language.
 */
export function guardNarrative(
  text: string,
  language: Language,
  kind: BriefKind = "weekly_reflection",
): NarrativeGuardResult {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: false, reason: "empty" };
  if (trimmed.length > NARRATIVE_MAX_CHARS) return { ok: false, reason: "too_long" };
  if (kind === "weekly_reflection" && countSentences(trimmed) > WEEKLY_MAX_SENTENCES) {
    return { ok: false, reason: "too_many_sentences" };
  }
  const probe = trimmed.normalize("NFKC");
  if (!matchesLanguage(probe, language)) return { ok: false, reason: "wrong_language" };
  for (const [reason, re] of GUARD_RULES) if (re.test(probe)) return { ok: false, reason };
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
    return en
      ? "There are no check-ins in this window yet, and that is completely okay. Whenever it feels right, a quick tap or a short note is enough."
      : "이 기간에는 아직 기록이 없어요. 괜찮아요, 생각날 때 짧게 남겨도 충분해요.";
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
 * Generates the narrative with LLM_TIMEOUT_BRIEF_MS and composes contentMd.
 * NEVER throws. On timeout, provider error, invalid JSON, schema mismatch,
 * PII block or invalid env (`fallbackReason` = the LlmFailureReason), or a
 * guardNarrative rejection (`"guard_rejected"`): composeFallbackBrief content,
 * `fallback: true`, `modelUsed: FALLBACK_MODEL_USED`.
 */
export async function runBrief(prepared: PreparedBrief, provider?: LlmProvider): Promise<BriefRunResult> {
  const { kind, language } = prepared;
  let reason: BriefFallbackReason;
  try {
    const result = await callLlmJson(
      {
        task: kind === "weekly_reflection" ? "weekly_brief" : "clinic_brief",
        system: BRIEF_SYSTEM_PROMPTS[kind][language],
        payload: prepared.payload,
        jsonSchema: BRIEF_JSON_SCHEMA,
        timeoutMs: getLlmEnv().LLM_TIMEOUT_BRIEF_MS,
      },
      BriefOutputSchema,
      provider,
    );
    if (!result.ok) {
      reason = result.reason;
    } else {
      const narrative = result.data.narrative.trim();
      if (guardNarrative(narrative, language, kind).ok) {
        return {
          contentMd: composeBrief(kind, language, prepared.headerMd, narrative),
          modelUsed: result.modelUsed,
          fallback: false,
          fallbackReason: null,
        };
      }
      reason = "guard_rejected";
    }
  } catch (err) {
    // getLlmEnv throws EnvError on an invalid LLM env; anything else is a malformed PreparedBrief.
    reason = err instanceof EnvError ? "not_configured" : "provider_error";
  }
  return { contentMd: fallbackContent(prepared), modelUsed: FALLBACK_MODEL_USED, fallback: true, fallbackReason: reason };
}
