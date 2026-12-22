/** Today's Body Feel chips <-> body_signals (mapping in the SPEC decision log, "M4 Today chip mapping"). */
import type { BodySignalsPatch, DailyLog } from "@/lib/domain/types";

export type BodyChip = "warmGood" | "coldHands" | "coldBelly" | "bloated" | "poorSleep";

export function bodyChipOn(log: DailyLog, chip: BodyChip): boolean {
  const b = log.bodySignals;
  switch (chip) {
    case "warmGood":
      return b.digestion === "good";
    case "coldHands":
      return b.cold_hands_feet === true;
    case "coldBelly":
      return b.lower_abdomen_cold === true;
    case "bloated":
      return b.bloating === true || b.digestion === "poor";
    case "poorSleep":
      return b.sleep === "poor";
  }
}

/**
 * Body-feel chip → body_signals patch. Turning a chip off clears ("not logged")
 * rather than asserting the opposite. The two digestion chips are mutually exclusive.
 */
export function bodyChipPatch(log: DailyLog, chip: BodyChip, on: boolean): BodySignalsPatch {
  const b = log.bodySignals;
  switch (chip) {
    case "warmGood":
      return on ? { digestion: "good", ...(b.bloating === true ? { bloating: null } : {}) } : { digestion: null };
    case "coldHands":
      return { cold_hands_feet: on ? true : null };
    case "coldBelly":
      return { lower_abdomen_cold: on ? true : null };
    case "bloated":
      return on
        ? { bloating: true, digestion: "poor" }
        : { bloating: null, ...(b.digestion === "poor" ? { digestion: null } : {}) };
    case "poorSleep":
      return { sleep: on ? "poor" : null };
  }
}
