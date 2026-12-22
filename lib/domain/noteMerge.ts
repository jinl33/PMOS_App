/**
 * Merge a validated LLM extraction (ParsedNote) onto the stored daily_logs row
 * for /api/parse-note (SPEC §5.1, types.ts ParseNoteRequest notes). Pure.
 *
 * - hanYakDoses: resolveHanYakDoses(stored, han_yak_count, han_yak_scope) (Option A).
 * - cycleSignal / energyLevel: a non-null parsed value overwrites (including an
 *   explicit "none"); null/absent keeps stored. A missing row counts as
 *   cycleSignal 'none', energyLevel null.
 * - bodySignals: each non-null parsed key overwrites that key; null/absent
 *   keeps it. The stored `mood` (never extracted) is always kept. Output keys
 *   follow BodySignalsSchema order.
 * - supplementsTaken: union with case-insensitive, trimmed dedupe; stored
 *   spellings and order first, then new tags in parsed order; blank tags are
 *   dropped; capped at SUPPLEMENTS_MAX_PER_DAY (stored tags win).
 * - appliedFields: only paths whose value changed, in the order
 *   hanYakDoses, cycleSignal, energyLevel, supplementsTaken, bodySignals.<key>.
 * Inputs are never mutated. Throws RangeError (from resolveHanYakDoses) when the
 * stored hanYakDoses is outside 0..3, which the DB CHECK makes impossible.
 */
import { resolveHanYakDoses } from "./hanYak";
import {
  SUPPLEMENTS_MAX_PER_DAY,
  type BodySignals,
  type CycleSignal,
  type DailyLog,
  type ParsedNote,
} from "./types";

export interface NoteMergeResult {
  hanYakDoses: number | null;
  cycleSignal: CycleSignal;
  energyLevel: number | null;
  bodySignals: BodySignals;
  supplementsTaken: string[];
  appliedFields: string[];
}

export type StoredLogFields = Pick<
  DailyLog,
  "hanYakDoses" | "cycleSignal" | "energyLevel" | "bodySignals" | "supplementsTaken"
>;

/** Extractable body-signal keys, in BodySignalsSchema order (mood is never extracted). */
const PARSED_BODY_KEYS = [
  "cold_hands_feet",
  "lower_abdomen_cold",
  "digestion",
  "sleep",
  "bloating",
  "pelvic_twinge",
  "acne_flare",
] as const;

function mergeSupplements(stored: readonly string[], parsed: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of [...stored, ...parsed]) {
    const spelling = tag.trim();
    const key = spelling.toLowerCase();
    if (spelling === "" || seen.has(key) || out.length >= SUPPLEMENTS_MAX_PER_DAY) continue;
    seen.add(key);
    out.push(spelling);
  }
  return out;
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, i) => value === b[i]);

export function mergeParsedNote(stored: StoredLogFields | null, parsed: ParsedNote): NoteMergeResult {
  const applied: string[] = [];

  const hanYak = resolveHanYakDoses(stored?.hanYakDoses ?? null, parsed.han_yak_count, parsed.han_yak_scope);
  if (hanYak.changed) applied.push("hanYakDoses");

  const storedCycle: CycleSignal = stored?.cycleSignal ?? "none";
  const cycleSignal = parsed.cycle_signal ?? storedCycle;
  if (cycleSignal !== storedCycle) applied.push("cycleSignal");

  const storedEnergy = stored?.energyLevel ?? null;
  const energyLevel = parsed.energy_level ?? storedEnergy;
  if (energyLevel !== storedEnergy) applied.push("energyLevel");

  const storedSupplements = stored?.supplementsTaken ?? [];
  const supplementsTaken = mergeSupplements(storedSupplements, parsed.supplements_taken);
  if (!sameList(supplementsTaken, storedSupplements)) applied.push("supplementsTaken");

  const storedBody: BodySignals = stored?.bodySignals ?? {};
  const merged: Record<string, unknown> = {};
  for (const key of PARSED_BODY_KEYS) {
    const next = parsed.body_signals[key];
    const value = next ?? storedBody[key];
    if (value !== undefined) merged[key] = value;
    if (next !== null && next !== undefined && next !== storedBody[key]) applied.push(`bodySignals.${key}`);
  }
  if (storedBody.mood !== undefined) merged.mood = storedBody.mood;

  return {
    hanYakDoses: hanYak.value,
    cycleSignal,
    energyLevel,
    bodySignals: merged as BodySignals,
    supplementsTaken,
    appliedFields: applied,
  };
}
