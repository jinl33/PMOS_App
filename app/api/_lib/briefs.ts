/**
 * Shared generate-or-reuse flow for POST /api/briefs/{weekly,clinic} (SPEC §5.2, §5.3).
 *
 * 1. One read-only snapshot: regimens, logs up to dateTo, snapshot time.
 * 2. WindowStats from lib/domain (the LLM never counts); note snippets from the window.
 * 3. prepareBrief (pure). A PiiLeakError serves composeFallbackBrief (the same
 *    deterministic content as runBrief's fallback) without any provider call.
 * 4. Cache: reuse only when forceRegenerate is not set, the input digest and the
 *    canonical WindowStats match, model_used equals the current provider's
 *    label (never the fallback template; nothing is reused when no provider
 *    resolves), and no log in the window changed after the cached row's created_at.
 * 5. Otherwise runBrief (never throws) and store the result. Fallback rows are
 *    stored with model_used = FALLBACK_MODEL_USED and are never served from cache.
 * Logs carry reasons and PII categories only, never note text.
 */
import {
  composeFallbackBrief,
  FALLBACK_MODEL_USED,
  prepareBrief,
  runBrief,
  type BriefKind,
  type PreparedBrief,
} from "@/lib/ai/generateBrief";
import { getLlmProvider, modelLabel } from "@/lib/ai/provider";
import { buildScrubContext, canonicalJson, PiiLeakError } from "@/lib/ai/sanitize";
import { addDays } from "@/lib/domain/dates";
import { computeWindowStats } from "@/lib/domain/stats";
import { WindowStatsSchema, type BriefResponse, type IsoDate, type Language } from "@/lib/domain/types";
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

/**
 * Label of the provider that would generate right now (`name:model`), or null
 * when none resolves (invalid LLM env): then no cached row is reused.
 */
function currentModelLabel(): string | null {
  try {
    return modelLabel(getLlmProvider());
  } catch {
    return null;
  }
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
    const brief = await insertBrief(userId, {
      ...key,
      computedStats: stats,
      // Byte-identical to runBrief's fallback content (header, reflection heading, template, disclaimer).
      contentMd: composeFallbackBrief({ kind, language, lookbackDays, stats }),
      modelUsed: FALLBACK_MODEL_USED,
      inputDigest: null,
      createdAt: snapshotAt,
    });
    console.warn(
      `[${context}] brief fallback stored: reason=pii_blocked (categories: ${err.categories.join(", ")})`,
    );
    return { brief, cached: false };
  }

  const modelUsed = currentModelLabel();
  if (!input.forceRegenerate && modelUsed !== null) {
    const cached = await findReusableBrief(userId, key, {
      inputDigest: prepared.inputDigest,
      modelUsed,
      fallbackModelUsed: FALLBACK_MODEL_USED,
    });
    // The digest already covers the stats; the canonical comparison guards against digest-scheme drift.
    // Both sides go through WindowStatsSchema (the stored DTO already did), so schema defaults compare equal.
    if (cached && canonicalJson(cached.computedStats) === canonicalJson(WindowStatsSchema.parse(stats))) {
      return { brief: cached, cached: true };
    }
  }

  const result = await runBrief(prepared);
  const brief = await insertBrief(userId, {
    ...key,
    computedStats: stats,
    contentMd: result.contentMd,
    modelUsed: result.modelUsed,
    inputDigest: prepared.inputDigest,
    createdAt: snapshotAt,
  });
  if (result.fallback) {
    // The reason only: never the narrative, notes or payload.
    console.warn(`[${context}] brief fallback stored: reason=${result.fallbackReason ?? "unknown"}`);
  }
  return { brief, cached: false };
}
