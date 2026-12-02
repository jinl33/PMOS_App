/**
 * Deterministic number helpers for persisted/compared stats (pure).
 */

/**
 * Round to 2 decimals, half away from zero, on the number's shortest decimal
 * representation, so binary floating error never flips a tie
 * (1.005 → 1.01, 0.125 → 0.13, −0.125 → −0.13). The result is never −0
 * (−0.004 → 0), which keeps canonical-JSON comparisons of WindowStats stable.
 *
 * Throws RangeError for NaN or ±Infinity. Magnitudes >= 2^52 are already
 * integers and are returned unchanged.
 */
export function round2(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError("round2: expected a finite number");
  const abs = Math.abs(value);
  if (abs >= 2 ** 52) return value;
  // Shift the decimal point by editing the exponent of the shortest decimal
  // representation, instead of multiplying (1.005 * 100 === 100.49999999999999).
  const [digits, exponent] = abs.toExponential().split("e");
  const scaled = Number(`${digits}e${Number(exponent) + 2}`);
  const rounded = Math.round(scaled) / 100;
  return rounded === 0 ? 0 : Math.sign(value) * rounded;
}
