/**
 * 한약 dose resolution from a parsed note (SPEC §5.1 Option A). Pure.
 * The LLM only classifies (count + scope); TypeScript does the arithmetic.
 */
import { HAN_YAK_MAX_DOSES, type HanYakResolver } from "./types";

/** A usable pouch count: a finite, non-negative integer. */
function isValidCount(count: number | null | undefined): count is number {
  return typeof count === "number" && Number.isInteger(count) && count >= 0;
}

/** A stored han_yak_doses value: null/undefined, or an integer 0..HAN_YAK_MAX_DOSES. */
function isValidStored(stored: number | null | undefined): boolean {
  if (stored === null || stored === undefined) return true;
  return Number.isInteger(stored) && stored >= 0 && stored <= HAN_YAK_MAX_DOSES;
}

/**
 * - day_total + valid count → clamp(count, 0, HAN_YAK_MAX_DOSES)
 * - additional + valid count → Math.min(HAN_YAK_MAX_DOSES, (stored ?? 0) + count)
 * - anything else (both null, mismatched pair, invalid count, unknown scope) →
 *   no-op `{ value: stored ?? null, changed: false }`
 * `changed` is true only when `value` differs from `stored ?? null`.
 * Throws RangeError when `stored` is outside the DB range (programming error).
 */
export const resolveHanYakDoses: HanYakResolver = (stored, count, scope) => {
  if (!isValidStored(stored)) {
    throw new RangeError(`resolveHanYakDoses: stored must be null or an integer 0..${HAN_YAK_MAX_DOSES}`);
  }
  const current = stored ?? null;
  if (!isValidCount(count)) return { value: current, changed: false };

  let value: number;
  if (scope === "day_total") {
    value = Math.min(HAN_YAK_MAX_DOSES, Math.max(0, count));
  } else if (scope === "additional") {
    value = Math.min(HAN_YAK_MAX_DOSES, (current ?? 0) + count);
  } else {
    return { value: current, changed: false };
  }
  return { value, changed: value !== current };
};
