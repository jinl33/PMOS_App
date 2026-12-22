/**
 * regimens repository. Every query is scoped by `userId`; another user's id is
 * indistinguishable from an unknown id (not_found).
 */
import { and, asc, eq } from "drizzle-orm";
import { getDb, withTransaction, type Db, type DbTransaction } from "@/db";
import { regimens, type NewRegimenRow } from "@/db/schema";
import type { Regimen, RegimenCreate, RegimenPatch } from "@/lib/domain/types";
import { toRegimenDto } from "./mappers";
import { repoFail, repoOk, type RepoResult } from "./result";

/** Stable order: startedAt asc, then createdAt asc, then id. */
const REGIMEN_ORDER = [asc(regimens.startedAt), asc(regimens.createdAt), asc(regimens.id)] as const;

export async function listRegimens(userId: string, db: Db | DbTransaction = getDb()): Promise<Regimen[]> {
  const rows = await db
    .select()
    .from(regimens)
    .where(eq(regimens.userId, userId))
    .orderBy(...REGIMEN_ORDER);
  return rows.map(toRegimenDto);
}

export async function getRegimen(userId: string, id: string): Promise<Regimen | null> {
  const rows = await getDb()
    .select()
    .from(regimens)
    .where(and(eq(regimens.userId, userId), eq(regimens.id, id)))
    .limit(1);
  return rows[0] ? toRegimenDto(rows[0]) : null;
}

/** Inserts a validated RegimenCreate (RegimenCreateSchema already enforces dates and the pill-stop type rule). */
export async function createRegimen(userId: string, input: RegimenCreate): Promise<Regimen> {
  const rows = await getDb()
    .insert(regimens)
    .values({
      userId,
      type: input.type,
      label: input.label,
      clinicName: input.clinicName ?? null,
      focusTags: input.focusTags ?? [],
      startedAt: input.startedAt,
      endedAt: input.endedAt ?? null,
      isBaselinePillStop: input.isBaselinePillStop ?? false,
      notes: input.notes ?? null,
    })
    .returning();
  return toRegimenDto(rows[0]);
}

/**
 * Partial update (absent = unchanged, null clears a nullable field). Runs in a
 * transaction with the row locked, so the merged-state checks see what is written:
 * - unknown id, or another user's id → not_found
 * - isBaselinePillStop: true on a non-western_med regimen → validation_error
 * - endedAt < startedAt after merging the patch onto the stored row → validation_error
 */
export async function patchRegimen(userId: string, id: string, patch: RegimenPatch): Promise<RepoResult<Regimen>> {
  return withTransaction(async (tx) => {
    const current = await tx
      .select()
      .from(regimens)
      .where(and(eq(regimens.userId, userId), eq(regimens.id, id)))
      .limit(1)
      .for("update");
    const row = current[0];
    if (!row) return repoFail("not_found", "Regimen not found");

    if (patch.isBaselinePillStop === true && row.type !== "western_med") {
      return repoFail("validation_error", "isBaselinePillStop requires type 'western_med'");
    }
    const startedAt = patch.startedAt ?? row.startedAt;
    const endedAt = patch.endedAt !== undefined ? patch.endedAt : row.endedAt;
    if (endedAt !== null && endedAt < startedAt) {
      return repoFail("validation_error", "endedAt must be on or after startedAt");
    }

    const set: Partial<NewRegimenRow> = {};
    if (patch.label !== undefined) set.label = patch.label;
    if (patch.clinicName !== undefined) set.clinicName = patch.clinicName;
    if (patch.focusTags !== undefined) set.focusTags = patch.focusTags;
    if (patch.startedAt !== undefined) set.startedAt = patch.startedAt;
    if (patch.endedAt !== undefined) set.endedAt = patch.endedAt;
    if (patch.isBaselinePillStop !== undefined) set.isBaselinePillStop = patch.isBaselinePillStop;
    if (patch.notes !== undefined) set.notes = patch.notes;

    const updated = await tx
      .update(regimens)
      .set(set)
      .where(and(eq(regimens.userId, userId), eq(regimens.id, id)))
      .returning();
    return repoOk(toRegimenDto(updated[0]));
  });
}
