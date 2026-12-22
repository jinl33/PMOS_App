/**
 * DB row → API DTO mappers (AGENTS.md "API rules").
 *
 * - TIMESTAMPTZ (JS Date from Drizzle) → toISOString().
 * - DATE columns are already "YYYY-MM-DD" strings (db/index.ts, mode: "string").
 * - regimens.focus_tags / is_baseline_pill_stop are nullable in SQL → [] / false.
 * - JSONB is re-validated on the way out, so a DTO always passes its zod schema:
 *   body_signals keeps only keys that pass BodySignalsSchema; llm_parsed_json is
 *   ParsedNoteSchema output or null. Problems are logged by key name only, never values.
 * - No id / user_id is exposed for daily logs.
 */
import { z } from "zod";
import type { DailyLogRow, GeneratedBriefRow, RegimenRow } from "@/db/schema";
import {
  BodySignalsSchema,
  ParsedNoteSchema,
  WindowStatsSchema,
  type BodySignals,
  type Brief,
  type DailyLog,
  type ParsedNote,
  type Regimen,
} from "@/lib/domain/types";

/** TIMESTAMPTZ → ISO-8601 string. Accepts a string defensively (raw pool rows). */
export function toTimestamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

const BODY_SIGNAL_SHAPE: Readonly<Record<string, z.ZodType>> = BodySignalsSchema.shape;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Stored body_signals → BodySignals. A fully valid object passes through
 * BodySignalsSchema; otherwise each known key is validated on its own and
 * unknown or invalid keys are dropped (logged by key name only).
 */
export function toBodySignals(raw: unknown): BodySignals {
  const whole = BodySignalsSchema.safeParse(raw ?? {});
  if (whole.success) return whole.data;

  const result: Record<string, unknown> = {};
  const dropped: string[] = [];
  if (isRecord(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      const known = Object.hasOwn(BODY_SIGNAL_SHAPE, key);
      const parsed = known ? BODY_SIGNAL_SHAPE[key].safeParse(value) : null;
      if (parsed?.success && parsed.data !== undefined) result[key] = parsed.data;
      else dropped.push(known ? key : "(unknown key)");
    }
  } else {
    dropped.push("(not an object)");
  }
  console.warn(`[repo] body_signals: dropped invalid entries: ${dropped.join(", ")}`);
  return BodySignalsSchema.parse(result);
}

/** Stored llm_parsed_json → ParsedNote, or null when absent or no longer valid. */
export function toParsedNote(raw: unknown): ParsedNote | null {
  if (raw === null || raw === undefined) return null;
  const parsed = ParsedNoteSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  console.warn("[repo] llm_parsed_json failed ParsedNoteSchema; returning null");
  return null;
}

export function toDailyLogDto(row: DailyLogRow): DailyLog {
  return {
    logDate: row.logDate,
    hanYakDoses: row.hanYakDoses,
    cycleSignal: row.cycleSignal,
    energyLevel: row.energyLevel,
    bodySignals: toBodySignals(row.bodySignals),
    supplementsTaken: row.supplementsTaken,
    rawNote: row.rawNote,
    llmParsedJson: toParsedNote(row.llmParsedJson),
    userVerified: row.userVerified,
    createdAt: toTimestamp(row.createdAt),
    updatedAt: toTimestamp(row.updatedAt),
  };
}

export function toRegimenDto(row: RegimenRow): Regimen {
  return {
    id: row.id,
    type: row.type,
    label: row.label,
    clinicName: row.clinicName,
    focusTags: row.focusTags ?? [],
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    isBaselinePillStop: row.isBaselinePillStop ?? false,
    notes: row.notes,
    createdAt: toTimestamp(row.createdAt),
  };
}

/**
 * generated_briefs row → Brief. computed_stats is written only from validated
 * WindowStats, so a parse failure means a corrupt row: it throws (→ generic 500).
 * input_digest is a server-side cache key and is not part of the DTO.
 */
export function toBriefDto(row: GeneratedBriefRow): Brief {
  return {
    id: row.id,
    briefType: row.briefType,
    language: row.language,
    dateFrom: row.dateFrom,
    dateTo: row.dateTo,
    computedStats: WindowStatsSchema.parse(row.computedStats),
    contentMd: row.contentMd,
    modelUsed: row.modelUsed,
    createdAt: toTimestamp(row.createdAt),
  };
}
