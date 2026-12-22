/**
 * generated_briefs repository. Wave 2 adds the cache lookup / insert used by
 * /api/briefs/{weekly,clinic} (input_digest, migration 002) to this module.
 */
import { asc, eq } from "drizzle-orm";
import { getDb, type Db, type DbTransaction } from "@/db";
import { generatedBriefs } from "@/db/schema";
import type { Brief } from "@/lib/domain/types";
import { toBriefDto } from "./mappers";

/** Every brief of the user, oldest first (createdAt asc, then id). */
export async function listAllBriefs(userId: string, db: Db | DbTransaction = getDb()): Promise<Brief[]> {
  const rows = await db
    .select()
    .from(generatedBriefs)
    .where(eq(generatedBriefs.userId, userId))
    .orderBy(asc(generatedBriefs.createdAt), asc(generatedBriefs.id));
  return rows.map(toBriefDto);
}
