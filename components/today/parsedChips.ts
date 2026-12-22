/**
 * Confirmation chips for /api/parse-note results. Each chip remembers the
 * value before the note (`prev`) and the parsed value (`next`), so turning a
 * chip off restores exactly what was there, and turning it on re-applies it.
 * Labels are derived at render time, so they follow the KR/EN toggle.
 */
import type { BodySignals, CycleSignal, DailyLog, DailyLogPatch } from "@/lib/domain/types";
import type { Dictionary } from "@/lib/i18n/strings";
import { hasName, sameName } from "./logPatch";

type BodyKey = Exclude<keyof BodySignals, "mood">;
const BODY_KEYS: readonly BodyKey[] = [
  "cold_hands_feet",
  "lower_abdomen_cold",
  "digestion",
  "sleep",
  "bloating",
  "pelvic_twinge",
  "acne_flare",
];

export type ParsedChip = { key: string; active: boolean } & (
  | { kind: "hanYakDoses"; prev: number | null; next: number }
  | { kind: "energyLevel"; prev: number | null; next: number }
  | { kind: "cycleSignal"; prev: CycleSignal; next: CycleSignal }
  | { kind: "body"; field: BodyKey; prev: BodySignals[BodyKey]; next: NonNullable<BodySignals[BodyKey]> }
  | { kind: "supplement"; name: string }
);

function isBodyKey(value: string): value is BodyKey {
  return (BODY_KEYS as readonly string[]).includes(value);
}

/** Chips for the fields the server reports as changed by the note. */
export function buildParsedChips(appliedFields: readonly string[], before: DailyLog, after: DailyLog): ParsedChip[] {
  const chips: ParsedChip[] = [];
  for (const path of appliedFields) {
    if (path === "hanYakDoses" && after.hanYakDoses !== null && after.hanYakDoses !== before.hanYakDoses) {
      chips.push({ key: path, active: true, kind: "hanYakDoses", prev: before.hanYakDoses, next: after.hanYakDoses });
    } else if (path === "energyLevel" && after.energyLevel !== null && after.energyLevel !== before.energyLevel) {
      chips.push({ key: path, active: true, kind: "energyLevel", prev: before.energyLevel, next: after.energyLevel });
    } else if (path === "cycleSignal" && after.cycleSignal !== before.cycleSignal) {
      chips.push({ key: path, active: true, kind: "cycleSignal", prev: before.cycleSignal, next: after.cycleSignal });
    } else if (path === "supplementsTaken") {
      for (const name of after.supplementsTaken) {
        if (!hasName(before.supplementsTaken, name)) {
          chips.push({ key: `supplement:${name.toLocaleLowerCase()}`, active: true, kind: "supplement", name });
        }
      }
    } else if (path.startsWith("bodySignals.")) {
      const field = path.slice("bodySignals.".length);
      if (!isBodyKey(field)) continue;
      const next = after.bodySignals[field];
      if (next === undefined || next === before.bodySignals[field]) continue;
      chips.push({ key: path, active: true, kind: "body", field, prev: before.bodySignals[field], next });
    }
  }
  return chips;
}

/** The PUT patch that sets this chip on (re-apply) or off (restore the pre-note value). */
export function chipPatch(chip: ParsedChip, turnOn: boolean, current: DailyLog): DailyLogPatch {
  switch (chip.kind) {
    case "hanYakDoses":
      return { hanYakDoses: turnOn ? chip.next : chip.prev };
    case "energyLevel":
      return { energyLevel: turnOn ? chip.next : chip.prev };
    case "cycleSignal":
      return { cycleSignal: turnOn ? chip.next : chip.prev };
    case "body":
      return { bodySignals: { [chip.field]: turnOn ? chip.next : (chip.prev ?? null) } };
    case "supplement": {
      const list = current.supplementsTaken;
      if (turnOn) return { supplementsTaken: hasName(list, chip.name) ? [...list] : [...list, chip.name] };
      return { supplementsTaken: list.filter((item) => !sameName(item, chip.name)) };
    }
  }
}

function bodyLabel(t: Dictionary, field: BodyKey, value: NonNullable<BodySignals[BodyKey]>): string {
  const p = t.parsed;
  switch (field) {
    case "cold_hands_feet":
      return value ? p.coldHandsTrue : p.coldHandsFalse;
    case "lower_abdomen_cold":
      return value ? p.coldBellyTrue : p.coldBellyFalse;
    case "bloating":
      return value ? p.bloatingTrue : p.bloatingFalse;
    case "pelvic_twinge":
      return value ? p.twingeTrue : p.twingeFalse;
    case "acne_flare":
      return value ? p.acneTrue : p.acneFalse;
    case "digestion":
      return value === "good" ? p.digestionGood : value === "ok" ? p.digestionOk : p.digestionPoor;
    case "sleep":
      return value === "good" ? p.sleepGood : value === "ok" ? p.sleepOk : p.sleepPoor;
  }
}

export function cycleLabel(t: Dictionary, signal: CycleSignal): string {
  switch (signal) {
    case "none":
      return t.parsed.cycleNone;
    case "cramps":
      return t.checkIn.cycleCramps;
    case "spotting":
      return t.checkIn.cycleSpotting;
    case "natural_period":
      return t.checkIn.cyclePeriod;
    case "withdrawal_bleed":
      return t.parsed.withdrawal;
  }
}

export function energyLabel(t: Dictionary, level: number): string {
  return level === 1 ? t.checkIn.energyLow : level === 2 ? t.checkIn.energySteady : t.checkIn.energyGood;
}

export function chipLabel(t: Dictionary, chip: ParsedChip, supplementName: (name: string) => string): string {
  switch (chip.kind) {
    case "hanYakDoses":
      return t.parsed.hanYak(chip.next);
    case "energyLevel":
      return t.parsed.energy(energyLabel(t, chip.next));
    case "cycleSignal":
      return cycleLabel(t, chip.next);
    case "body":
      return bodyLabel(t, chip.field, chip.next);
    case "supplement":
      return t.parsed.supplement(supplementName(chip.name));
  }
}
