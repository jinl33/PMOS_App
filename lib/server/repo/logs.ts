/**
 * daily_logs repository. Every query is scoped by `userId`; every write sets
 * updated_at = now() explicitly (the brief cache depends on it; no trigger).
 *
 * POST /api/parse-note uses appendRawNote (phase 1) and applyParsedMerge
 * (phase 3); the LLM call between them runs outside any transaction (SPEC §5.1).
 */
import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import type { PgInsertValue, PgUpdateSetSource } from "drizzle-orm/pg-core";
import { getDb, withTransaction, type Db, type DbTransaction } from "@/db";
import { dailyLogs, type NewDailyLogRow } from "@/db/schema";
import { mergeParsedNote } from "@/lib/domain/noteMerge";
import {
  HAN_YAK_MAX_DOSES,
  RAW_NOTE_STORED_MAX_CHARS,
  type BodySignals,
  type DailyLog,
  type DailyLogPatch,
  type IsoDate,
  type ParsedNote,
} from "@/lib/domain/types";
import { toDailyLogDto } from "./mappers";
import { repoFail, repoOk, type RepoResult } from "./result";

const logKey = (userId: string, date: IsoDate) => and(eq(dailyLogs.userId, userId), eq(dailyLogs.logDate, date));

/** The day's log, or null when nothing was logged. */
export async function getLog(userId: string, date: IsoDate): Promise<DailyLog | null> {
  const rows = await getDb().select().from(dailyLogs).where(logKey(userId, date)).limit(1);
  return rows[0] ? toDailyLogDto(rows[0]) : null;
}

/** Logs with from <= log_date <= to, ascending by date. Range limits are the caller's job. */
export async function listLogsInRange(userId: string, from: IsoDate, to: IsoDate): Promise<DailyLog[]> {
  const rows = await getDb()
    .select()
    .from(dailyLogs)
    .where(and(eq(dailyLogs.userId, userId), gte(dailyLogs.logDate, from), lte(dailyLogs.logDate, to)))
    .orderBy(asc(dailyLogs.logDate));
  return rows.map(toDailyLogDto);
}

/** Every log with log_date <= date, ascending (anchor resolution and WindowStats). */
export async function listLogsUpTo(
  userId: string,
  date: IsoDate,
  db: Db | DbTransaction = getDb(),
): Promise<DailyLog[]> {
  const rows = await db
    .select()
    .from(dailyLogs)
    .where(and(eq(dailyLogs.userId, userId), lte(dailyLogs.logDate, date)))
    .orderBy(asc(dailyLogs.logDate));
  return rows.map(toDailyLogDto);
}

/** Every log of the user, ascending (export). */
export async function listAllLogs(userId: string, db: Db | DbTransaction = getDb()): Promise<DailyLog[]> {
  const rows = await db
    .select()
    .from(dailyLogs)
    .where(eq(dailyLogs.userId, userId))
    .orderBy(asc(dailyLogs.logDate));
  return rows.map(toDailyLogDto);
}

/** Split a body_signals patch into keys to set (non-null) and keys to delete (null). */
function splitBodySignalsPatch(patch: NonNullable<DailyLogPatch["bodySignals"]>) {
  const set: Record<string, unknown> = {};
  const remove: string[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) remove.push(key);
    else set[key] = value;
  }
  return { set: set as BodySignals, remove };
}

/**
 * Upsert one day's check-in fields in a single INSERT … ON CONFLICT statement.
 * - absent field → unchanged; present field → absolute set (null clears).
 *   hanYakDoses 0/1/2 therefore overwrites a stored 3.
 * - bodySignals merges per key: `(stored || set) - removed keys`.
 * - supplementsTaken replaces the whole array.
 * - updated_at = now() always; a missing row is created (cycle_signal defaults to 'none').
 */
export async function upsertLogPatch(userId: string, date: IsoDate, patch: DailyLogPatch): Promise<DailyLog> {
  // New rows get created_at/updated_at = now() from the column defaults.
  const fields: Partial<NewDailyLogRow> = {};
  if (patch.hanYakDoses !== undefined) fields.hanYakDoses = patch.hanYakDoses;
  if (patch.cycleSignal !== undefined) fields.cycleSignal = patch.cycleSignal;
  if (patch.energyLevel !== undefined) fields.energyLevel = patch.energyLevel;
  if (patch.supplementsTaken !== undefined) fields.supplementsTaken = patch.supplementsTaken;
  if (patch.rawNote !== undefined) fields.rawNote = patch.rawNote;
  if (patch.userVerified !== undefined) fields.userVerified = patch.userVerified;

  const insert: PgInsertValue<typeof dailyLogs> = { ...fields, userId, logDate: date };
  const update: PgUpdateSetSource<typeof dailyLogs> = { ...fields, updatedAt: sql`now()` };
  if (patch.bodySignals !== undefined) {
    const { set, remove } = splitBodySignalsPatch(patch.bodySignals);
    insert.bodySignals = set;
    let merged = sql`(${dailyLogs.bodySignals} || ${JSON.stringify(set)}::jsonb)`;
    for (const key of remove) merged = sql`(${merged} - ${key}::text)`;
    update.bodySignals = merged;
  }

  const rows = await getDb()
    .insert(dailyLogs)
    .values(insert)
    .onConflictDoUpdate({ target: [dailyLogs.userId, dailyLogs.logDate], set: update })
    .returning();
  return toDailyLogDto(rows[0]);
}

export interface IncrementHanYakResult {
  log: DailyLog;
  /** true when the stored value was already HAN_YAK_MAX_DOSES (nothing changed). */
  capped: boolean;
}

/**
 * Atomic, race-free 한약 increment (POST /api/logs/quick):
 *   INSERT (han_yak_doses = 1) ON CONFLICT (user_id, log_date) DO UPDATE
 *   SET han_yak_doses = LEAST(3, COALESCE(han_yak_doses, 0) + 1), updated_at = now()
 *   WHERE COALESCE(han_yak_doses, 0) < 3
 * The upsert's row lock serializes concurrent calls. When the stored value is
 * already 3 the WHERE skips the update (no RETURNING row) but Postgres still
 * locks the row, so the follow-up SELECT in the same transaction reads exactly
 * that capped row: capped = true, and updated_at is left alone (nothing changed).
 */
export async function incrementHanYak(userId: string, date: IsoDate): Promise<IncrementHanYakResult> {
  return withTransaction(async (tx) => {
    const updated = await tx
      .insert(dailyLogs)
      .values({ userId, logDate: date, hanYakDoses: 1 })
      .onConflictDoUpdate({
        target: [dailyLogs.userId, dailyLogs.logDate],
        set: {
          hanYakDoses: sql`LEAST(${HAN_YAK_MAX_DOSES}, COALESCE(${dailyLogs.hanYakDoses}, 0) + 1)`,
          updatedAt: sql`now()`,
        },
        setWhere: sql`COALESCE(${dailyLogs.hanYakDoses}, 0) < ${HAN_YAK_MAX_DOSES}`,
      })
      .returning();
    if (updated[0]) return { log: toDailyLogDto(updated[0]), capped: false };

    const current = await tx.select().from(dailyLogs).where(logKey(userId, date)).limit(1);
    if (!current[0]) throw new Error("incrementHanYak: capped row vanished inside its own transaction");
    return { log: toDailyLogDto(current[0]), capped: true };
  });
}

export interface AppendRawNoteResult {
  /** The row as it was BEFORE this note (null when the day had no row): the LLM "today so far" source. */
  previous: DailyLog | null;
  /** The row after the note was appended (committed). */
  log: DailyLog;
}

/** 400 message when an append would exceed RAW_NOTE_STORED_MAX_CHARS. Never echoes the note. */
export const RAW_NOTE_FULL_MESSAGE =
  `This day's note is full (${RAW_NOTE_STORED_MAX_CHARS} characters), so the new note was not added. ` +
  "Nothing was changed; please keep your text.";

/**
 * Phase 1 of POST /api/parse-note (SPEC §5.1): in one transaction, lock and
 * read the day's row, then upsert it with `note` appended to raw_note
 * (joined with "\n"; a NULL or blank stored note is replaced) and
 * updated_at = now(). Committed before any LLM call, so the note is never lost.
 * `note` must already be trimmed and non-empty (ParseNoteRequestSchema).
 *
 * Stored cap (SPEC §5.1 "Note length"): when the appended note would be longer
 * than RAW_NOTE_STORED_MAX_CHARS, nothing is written (updated_at unchanged)
 * and the result is validation_error. The length is checked on the locked
 * prior row in JS (same unit as the zod caps); the upsert's setWhere repeats
 * the check for the rare case where the row was inserted concurrently.
 */
export async function appendRawNote(
  userId: string,
  date: IsoDate,
  note: string,
): Promise<RepoResult<AppendRawNoteResult>> {
  return withTransaction(async (tx) => {
    const before = await tx.select().from(dailyLogs).where(logKey(userId, date)).for("update").limit(1);
    const prior = before[0] ?? null;
    const priorNote = prior?.rawNote ?? null;
    const next = priorNote === null || priorNote.trim() === "" ? note : `${priorNote}\n${note}`;
    if (next.length > RAW_NOTE_STORED_MAX_CHARS) return repoFail("validation_error", RAW_NOTE_FULL_MESSAGE);

    const blankStored = sql`${dailyLogs.rawNote} IS NULL OR ${dailyLogs.rawNote} ~ '^[[:space:]]*$'`;
    const rows = await tx
      .insert(dailyLogs)
      .values({ userId, logDate: date, rawNote: note })
      .onConflictDoUpdate({
        target: [dailyLogs.userId, dailyLogs.logDate],
        set: {
          // A locked prior row: the exact value checked above. No prior row but a
          // concurrent insert won the race: append in SQL so its note is kept.
          rawNote:
            prior !== null
              ? next
              : sql`CASE WHEN ${blankStored} THEN ${note}::text ELSE ${dailyLogs.rawNote} || chr(10) || ${note}::text END`,
          updatedAt: sql`now()`,
        },
        setWhere: sql`${blankStored} OR char_length(${dailyLogs.rawNote}) + 1 + ${note.length} <= ${RAW_NOTE_STORED_MAX_CHARS}`,
      })
      .returning();
    if (!rows[0]) return repoFail("validation_error", RAW_NOTE_FULL_MESSAGE);
    return repoOk({ previous: prior ? toDailyLogDto(prior) : null, log: toDailyLogDto(rows[0]) });
  });
}

export interface ApplyParsedMergeResult {
  log: DailyLog;
  /** NoteMergeResult.appliedFields: what the extraction changed on the fresh row. */
  appliedFields: string[];
}

/**
 * Phase 3 of POST /api/parse-note (SPEC §5.1): in a second transaction,
 * re-read the day's row FOR UPDATE, merge the validated extraction onto that
 * fresh row (mergeParsedNote: 한약 via resolveHanYakDoses against the fresh
 * stored value), and write the merged fields with llm_parsed_json = parsed,
 * user_verified = false and updated_at = now(). raw_note is left untouched.
 * The row normally exists (phase 1 committed it); the upsert only guards the
 * impossible case where it vanished.
 */
export async function applyParsedMerge(
  userId: string,
  date: IsoDate,
  parsed: ParsedNote,
): Promise<ApplyParsedMergeResult> {
  return withTransaction(async (tx) => {
    const current = await tx.select().from(dailyLogs).where(logKey(userId, date)).for("update").limit(1);
    const fresh = current[0] ? toDailyLogDto(current[0]) : null;
    const merged = mergeParsedNote(fresh, parsed);
    const fields = {
      hanYakDoses: merged.hanYakDoses,
      cycleSignal: merged.cycleSignal,
      energyLevel: merged.energyLevel,
      bodySignals: merged.bodySignals,
      supplementsTaken: merged.supplementsTaken,
      llmParsedJson: parsed,
      userVerified: false,
    } satisfies Partial<NewDailyLogRow>;
    const rows = await tx
      .insert(dailyLogs)
      .values({ ...fields, userId, logDate: date })
      .onConflictDoUpdate({
        target: [dailyLogs.userId, dailyLogs.logDate],
        set: { ...fields, updatedAt: sql`now()` },
      })
      .returning();
    return { log: toDailyLogDto(rows[0]), appliedFields: merged.appliedFields };
  });
}
