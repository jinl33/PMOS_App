import { isRegimenActiveOn } from "@/lib/domain/regimens";
import type { IsoDate, Regimen } from "@/lib/domain/types";

/** "a, b，c、d" → ["a", "b", "c", "d"] (trimmed, empty and duplicate entries dropped). */
export function parseTags(text: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of text.split(/[,，、\n]/)) {
    const tag = raw.trim();
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}

/**
 * Settings list order: regimens active on `today` (or not yet started and
 * open-ended) first, newest start first; then closed ones, latest end first.
 */
export function sortRegimens(regimens: readonly Regimen[], today: IsoDate): Regimen[] {
  const active = regimens.filter((r) => isRegimenActiveOn(r, today) || (r.endedAt === null && r.startedAt > today));
  const closed = regimens.filter((r) => !active.includes(r));
  active.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || a.label.localeCompare(b.label));
  closed.sort((a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? "") || b.startedAt.localeCompare(a.startedAt));
  return [...active, ...closed];
}
