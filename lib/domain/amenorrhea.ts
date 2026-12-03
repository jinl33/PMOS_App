/**
 * Amenorrhea & anchor counter (SPEC §4.1). Pure: `today` is passed in.
 *
 * - Active pill regimen (checked first, overrides everything below): while any
 *   isBaselinePillStop regimen has startedAt <= today and (endedAt null or
 *   endedAt > today), the count is suppressed: anchor fields and
 *   daysWithoutNaturalBleed are null, guardrailLevel 'none',
 *   countSuppressedReason 'active_pill_regimen'. endedAt === today is NOT
 *   active (the pill stopped today → pill_stop anchor, Day 0).
 * - Candidates (dates <= today only): latest natural_period log, latest
 *   withdrawal_bleed log, latest endedAt of an isBaselinePillStop regimen.
 * - Anchor = most recent candidate; same-date ties follow ANCHOR_TIE_BREAK_ORDER.
 * - Fallback only when no candidate exists: tracking_start = earliest regimen
 *   startedAt or log date (<= today).
 * - daysWithoutNaturalBleed = today − anchorDate (anchor day = Day 0).
 * - Every input date (today, each logDate, each regimen startedAt/endedAt) must
 *   be a valid IsoDate in 1900–2999, future-dated ones included; otherwise
 *   RangeError. A malformed date would otherwise sort wrongly as a string.
 */
import { assertIsoDate, diffDays, maxIsoDate, minIsoDate } from "./dates";
import { assertRegimenDates } from "./regimens";
import {
  ANCHOR_TIE_BREAK_ORDER,
  GUARDRAIL_OBGYN_DAYS,
  GUARDRAIL_SOFT_INFO_DAYS,
  type AmenorrheaState,
  type AnchorType,
  type ComputeAmenorrheaState,
  type GuardrailLevel,
  type IsoDate,
  type Regimen,
} from "./types";

type CandidateType = (typeof ANCHOR_TIE_BREAK_ORDER)[number];

/**
 * Guardrail level for a day count: < 75 none, 75–89 soft_info, >= 90
 * obgyn_check_nudge; null (no anchor) → none.
 * Throws RangeError for a negative or non-integer count (a programming error:
 * anchors are never later than today).
 */
export function guardrailLevelFor(days: number | null): GuardrailLevel {
  if (days === null) return "none";
  if (!Number.isInteger(days) || days < 0) {
    throw new RangeError("guardrailLevelFor: days must be a non-negative integer or null");
  }
  if (days >= GUARDRAIL_OBGYN_DAYS) return "obgyn_check_nudge";
  if (days >= GUARDRAIL_SOFT_INFO_DAYS) return "soft_info";
  return "none";
}

/**
 * A baseline pill regimen still being taken on `today`: started on or before
 * today and not yet stopped (endedAt null or after today). A pill that stops
 * today is no longer active; it becomes the pill_stop anchor at Day 0.
 */
export function isActivePillRegimen(
  regimen: Pick<Regimen, "startedAt" | "endedAt" | "isBaselinePillStop">,
  today: IsoDate,
): boolean {
  return regimen.isBaselinePillStop && regimen.startedAt <= today && (regimen.endedAt === null || regimen.endedAt > today);
}

export const computeAmenorrheaState: ComputeAmenorrheaState = ({ today, logs, regimens }) => {
  assertIsoDate(today);

  const latest: Record<CandidateType, IsoDate | null> = {
    natural_period: null,
    withdrawal_bleed: null,
    pill_stop: null,
  };
  let earliestRecord: IsoDate | null = null;
  let pillActive = false;

  for (const log of logs) {
    assertIsoDate(log.logDate);
    if (log.logDate > today) continue;
    earliestRecord = minIsoDate(earliestRecord, log.logDate);
    if (log.cycleSignal === "natural_period" || log.cycleSignal === "withdrawal_bleed") {
      latest[log.cycleSignal] = maxIsoDate(latest[log.cycleSignal], log.logDate);
    }
  }

  for (const regimen of regimens) {
    assertRegimenDates(regimen);
    if (isActivePillRegimen(regimen, today)) pillActive = true;
    if (regimen.startedAt <= today) earliestRecord = minIsoDate(earliestRecord, regimen.startedAt);
    if (regimen.isBaselinePillStop && regimen.endedAt !== null && regimen.endedAt <= today) {
      latest.pill_stop = maxIsoDate(latest.pill_stop, regimen.endedAt);
    }
  }

  // Every input date is validated above before the suppression short-circuit,
  // so an active pill never hides a malformed date.
  if (pillActive) {
    const suppressed: AmenorrheaState = {
      today,
      anchorType: null,
      anchorDate: null,
      daysWithoutNaturalBleed: null,
      guardrailLevel: "none",
      countSuppressedReason: "active_pill_regimen",
    };
    return suppressed;
  }

  // Walk candidates in tie-break priority; only a strictly later date replaces
  // the current pick, so an exact same-date tie keeps the higher-priority type.
  let anchorType: AnchorType | null = null;
  let anchorDate: IsoDate | null = null;
  for (const type of ANCHOR_TIE_BREAK_ORDER) {
    const date = latest[type];
    if (date !== null && (anchorDate === null || date > anchorDate)) {
      anchorType = type;
      anchorDate = date;
    }
  }

  if (anchorDate === null && earliestRecord !== null) {
    anchorType = "tracking_start";
    anchorDate = earliestRecord;
  }

  const daysWithoutNaturalBleed = anchorDate === null ? null : diffDays(today, anchorDate);
  const state: AmenorrheaState = {
    today,
    anchorType,
    anchorDate,
    daysWithoutNaturalBleed,
    guardrailLevel: guardrailLevelFor(daysWithoutNaturalBleed),
    countSuppressedReason: null,
  };
  return state;
};
