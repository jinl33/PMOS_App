/**
 * Client-side mirror of PUT /api/logs/:date patch semantics, used to show
 * optimistic state while saves are in flight:
 * absent field → unchanged; present field → absolute set (null clears);
 * bodySignals merges per key (null deletes the key); supplementsTaken replaces.
 */
import type { BodySignals, DailyLog, DailyLogPatch, IsoDate } from "@/lib/domain/types";

/** What a date with no stored row looks like (every field "not logged"). */
export function emptyLog(date: IsoDate): DailyLog {
  return {
    logDate: date,
    hanYakDoses: null,
    cycleSignal: "none",
    energyLevel: null,
    bodySignals: {},
    supplementsTaken: [],
    rawNote: null,
    llmParsedJson: null,
    userVerified: true,
    createdAt: "",
    updatedAt: "",
  };
}

export function applyPatch(log: DailyLog, patch: DailyLogPatch): DailyLog {
  const next: DailyLog = { ...log };
  if (patch.hanYakDoses !== undefined) next.hanYakDoses = patch.hanYakDoses;
  if (patch.cycleSignal !== undefined) next.cycleSignal = patch.cycleSignal;
  if (patch.energyLevel !== undefined) next.energyLevel = patch.energyLevel;
  if (patch.supplementsTaken !== undefined) next.supplementsTaken = [...patch.supplementsTaken];
  if (patch.rawNote !== undefined) next.rawNote = patch.rawNote;
  if (patch.userVerified !== undefined) next.userVerified = patch.userVerified;
  if (patch.bodySignals !== undefined) {
    const body: Record<string, unknown> = { ...log.bodySignals };
    for (const [key, value] of Object.entries(patch.bodySignals)) {
      if (value === undefined) continue;
      if (value === null) delete body[key];
      else body[key] = value;
    }
    next.bodySignals = body as BodySignals;
  }
  return next;
}

export function sameName(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
}

export function hasName(list: readonly string[], name: string): boolean {
  return list.some((item) => sameName(item, name));
}
