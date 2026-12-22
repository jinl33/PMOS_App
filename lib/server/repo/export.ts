/**
 * GET /api/export payload (data portability). One read-only REPEATABLE READ
 * transaction, so regimens, logs and briefs come from the same snapshot.
 * Push subscription keys are never exported.
 */
import { getDb } from "@/db";
import type { ExportResponse } from "@/lib/domain/types";
import { listAllBriefs } from "./briefs";
import { listAllLogs } from "./logs";
import { listRegimens } from "./regimens";

export const EXPORT_SCHEMA_VERSION = 1;

/** regimens by startedAt; dailyLogs ascending by date; briefs by createdAt. */
export async function exportAll(userId: string, now: Date = new Date()): Promise<ExportResponse> {
  return getDb().transaction(
    async (tx) => {
      const regimens = await listRegimens(userId, tx);
      const dailyLogs = await listAllLogs(userId, tx);
      const briefs = await listAllBriefs(userId, tx);
      return { schemaVersion: EXPORT_SCHEMA_VERSION, exportedAt: now.toISOString(), regimens, dailyLogs, briefs };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
