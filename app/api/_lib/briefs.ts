/**
 * Shared generate-or-reuse flow for POST /api/briefs/{weekly,clinic} (SPEC §5.2, §5.3).
 *
 * 1. One read-only snapshot: regimens, logs up to dateTo, snapshot time.
 * 2. WindowStats from lib/domain (the LLM never counts); note snippets from the window.
 * 3. prepareBrief (pure). A PiiLeakError serves the deterministic fallback
 *    (clinic header + template narrative) without any provider call.
 * 4. Cache: reuse only when forceRegenerate is not set, the input digest and the
 *    canonical WindowStats match, model_used is not the fallback template, and
 *    no log in the window changed after the cached row's created_at.
 * 5. Otherwise runBrief (never throws) and store the result. Fallback rows are
 *    stored with model_used = FALLBACK_MODEL_USED and are never served from cache.
 * Logs carry reasons and PII categories only, never note text.
 */
import {
  FALLBACK_MODEL_USED,
  fallbackNarrative,
  prepareBrief,
  renderClinicHeaderMd,
  runBrief,
  type BriefKind,
  type PreparedBrief,
} from "@/lib/ai/generateBrief";
import { buildScrubContext, canonicalJson, PiiLeakError } from "@/lib/ai/sanitize";
import { addDays } from "@/lib/domain/dates";
import { computeWindowStats } from "@/lib/domain/stats";
import type { BriefResponse, IsoDate, Language } from "@/lib/domain/types";
import { findReusableBrief, insertBrief, loadBriefInputs } from "@/lib/server/repo";

export interface ServeBriefInput {
  userId: string;
  kind: BriefKind;
  language: Language;
  lookbackDays: 7 | 30 | 60 | 90;
  dateTo: IsoDate;
  forceRegenerate: boolean;
  /** Log prefix, e.g. "briefs/weekly". */
  context: string;
}

export async function serveBrief(input: ServeBriefInput): Promise<BriefResponse> {
  const { userId, kind, language, lookbackDays, dateTo, context } = input;
  const dateFrom = addDays(dateTo, -(lookbackDays - 1));
  const key = { briefType: kind, language, dateFrom, dateTo };

  const { regimens, logs, snapshotAt } = await loadBriefInputs(userId, dateTo);
  const stats = computeWindowStats({ dateFrom, dateTo, logs, regimens });
  const notes = logs
    .filter((log) => log.logDate >= dateFrom && log.rawNote !== null && log.rawNote.trim() !== "")
    .map((log) => ({ logDate: log.logDate, rawNote: log.rawNote ?? "" }));
  const ctx = buildScrubContext(regimens);

  let prepared: PreparedBrief;
  try {
    prepared = prepareBrief({ kind, language, lookbackDays, stats, notes, ctx });
  } catch (err) {
    if (!(err instanceof PiiLeakError)) throw err;
    console.warn(`[${context}] brief payload blocked (categories: ${err.categories.join(", ")}); serving template`);
    const narrative = fallbackNarrative(kind, language, stats);
    const contentMd =
      kind === "weekly_reflection"
        ? narrative
        : `${renderClinicHeaderMd(stats, kind, language, lookbackDays)}\n\n${narrative}`;
    const brief = await insertBrief(userId, {
      ...key,
      computedStats: stats,
      contentMd,
      modelUsed: FALLBACK_MODEL_USED,
      inputDigest: null,
      createdAt: snapshotAt,
    });
    return { brief, cached: false };
  }

  if (!input.forceRegenerate) {
    const cached = await findReusableBrief(userId, key, prepared.inputDigest, FALLBACK_MODEL_USED);
    // The digest already covers the stats; the canonical comparison guards against digest-scheme drift.
    if (cached && canonicalJson(cached.computedStats) === canonicalJson(stats)) {
      return { brief: cached, cached: true };
    }
  }

  const result = await runBrief(prepared);
  if (result.fallback) {
    console.warn(`[${context}] LLM narrative unavailable; serving template (model ${result.modelUsed})`);
  }
  const brief = await insertBrief(userId, {
    ...key,
    computedStats: stats,
    contentMd: result.contentMd,
    modelUsed: result.modelUsed,
    inputDigest: prepared.inputDigest,
    createdAt: snapshotAt,
  });
  return { brief, cached: false };
}
