/**
 * generated_briefs repository: export listing plus the stale-proof brief cache
 * used by POST /api/briefs/{weekly,clinic} (SPEC §5.2, migration 002).
 */
import { and, asc, desc, eq, gt, gte, lte, ne, notExists, sql } from "drizzle-orm";
import { getDb, type Db, type DbTransaction } from "@/db";
import { dailyLogs, generatedBriefs } from "@/db/schema";
import type { Brief, BriefType, DailyLog, IsoDate, Language, Regimen, WindowStats } from "@/lib/domain/types";
import { listLogsUpTo } from "./logs";
import { toBriefDto } from "./mappers";
import { listRegimens } from "./regimens";

/** Every brief of the user, oldest first (createdAt asc, then id). */
export async function listAllBriefs(userId: string, db: Db | DbTransaction = getDb()): Promise<Brief[]> {
  const rows = await db
    .select()
    .from(generatedBriefs)
    .where(eq(generatedBriefs.userId, userId))
    .orderBy(asc(generatedBriefs.createdAt), asc(generatedBriefs.id));
  return rows.map(toBriefDto);
}

export interface BriefInputs {
  regimens: Regimen[];
  /** Every log with log_date <= dateTo, ascending. */
  logs: DailyLog[];
  /**
   * Transaction start time of the snapshot. Stored as the brief's created_at,
   * so a log edited while the LLM runs (updated_at > snapshotAt) still busts the cache.
   */
  snapshotAt: Date;
}

/** Regimens, logs up to `dateTo`, and the snapshot time, from one read-only REPEATABLE READ snapshot. */
export async function loadBriefInputs(userId: string, dateTo: IsoDate): Promise<BriefInputs> {
  return getDb().transaction(
    async (tx) => {
      const clock = await tx.execute<{ snapshot_at: Date | string }>(sql`SELECT now() AS snapshot_at`);
      const regimens = await listRegimens(userId, tx);
      const logs = await listLogsUpTo(userId, dateTo, tx);
      return { regimens, logs, snapshotAt: new Date(clock.rows[0].snapshot_at) };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

export interface BriefCacheKey {
  briefType: BriefType;
  language: Language;
  dateFrom: IsoDate;
  dateTo: IsoDate;
}

export interface BriefCacheMatch {
  /** Fresh sha256 digest from prepareBrief; NULL stored digests never match. */
  inputDigest: string;
  /** modelLabel of the provider that would generate now; only its own rows are reused. */
  modelUsed: string;
  /** model_used of template rows (FALLBACK_MODEL_USED); never reused. */
  fallbackModelUsed: string;
}

/**
 * Newest cached brief for the key that SPEC §5.2 allows to be reused:
 * input_digest equals `match.inputDigest`, model_used equals the current
 * provider's label (a provider or model switch regenerates) and is not the
 * fallback template, and no daily_logs row in [dateFrom, dateTo] has
 * updated_at later than the brief's created_at. forceRegenerate is the caller's job.
 */
export async function findReusableBrief(userId: string, key: BriefCacheKey, match: BriefCacheMatch): Promise<Brief | null> {
  const db = getDb();
  const newerLogEdit = db
    .select({ one: sql`1` })
    .from(dailyLogs)
    .where(
      and(
        eq(dailyLogs.userId, userId),
        gte(dailyLogs.logDate, key.dateFrom),
        lte(dailyLogs.logDate, key.dateTo),
        gt(dailyLogs.updatedAt, generatedBriefs.createdAt),
      ),
    );
  const rows = await db
    .select()
    .from(generatedBriefs)
    .where(
      and(
        eq(generatedBriefs.userId, userId),
        eq(generatedBriefs.briefType, key.briefType),
        eq(generatedBriefs.language, key.language),
        eq(generatedBriefs.dateFrom, key.dateFrom),
        eq(generatedBriefs.dateTo, key.dateTo),
        eq(generatedBriefs.inputDigest, match.inputDigest),
        eq(generatedBriefs.modelUsed, match.modelUsed),
        ne(generatedBriefs.modelUsed, match.fallbackModelUsed),
        notExists(newerLogEdit),
      ),
    )
    .orderBy(desc(generatedBriefs.createdAt), desc(generatedBriefs.id))
    .limit(1);
  return rows[0] ? toBriefDto(rows[0]) : null;
}

export interface NewBrief extends BriefCacheKey {
  computedStats: WindowStats;
  contentMd: string;
  modelUsed: string;
  /** null when no digest could be computed (PII-blocked fallback); such rows are never reused. */
  inputDigest: string | null;
  createdAt: Date;
}

export async function insertBrief(userId: string, brief: NewBrief): Promise<Brief> {
  const rows = await getDb()
    .insert(generatedBriefs)
    .values({ userId, ...brief })
    .returning();
  return toBriefDto(rows[0]);
}
