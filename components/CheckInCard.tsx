"use client";

import { useId, type ReactNode } from "react";
import type { BodySignalsPatch, CycleSignal, DailyLog, DailyLogPatch } from "@/lib/domain/types";
import ChoiceGroup from "./ChoiceGroup";
import { useStrings } from "./LocaleProvider";
import ToggleChip from "./ToggleChip";

type BodyChip = "warmGood" | "coldHands" | "coldBelly" | "bloated" | "poorSleep";

function bodyChipOn(log: DailyLog, chip: BodyChip): boolean {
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
function bodyChipPatch(log: DailyLog, chip: BodyChip, on: boolean): BodySignalsPatch {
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

function Section({ labelId, label, children, aside }: { labelId: string; label: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section aria-labelledby={labelId} className="flex flex-col gap-3 rounded-2xl border border-card-border bg-card p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id={labelId} className="text-base font-semibold text-charcoal">
          {label}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/**
 * The 4 oversized tap controls (SPEC §7). Every tap saves at once via `onSave`
 * (partial logs are valid). 한약 None / 1 / 2 are absolute writes that also
 * overwrite a stored 3, which shows as a neutral read-only note.
 */
export default function CheckInCard({
  log,
  onSave,
  disabled,
  variant = "today",
}: {
  log: DailyLog;
  onSave: (patch: DailyLogPatch) => void;
  disabled: boolean;
  /** "day" (timeline drawer) drops the word "today" from the 한약 label. */
  variant?: "today" | "day";
}) {
  const t = useStrings().checkIn;
  const ids = useId();
  const hanYakId = `${ids}-hanyak`;
  const energyId = `${ids}-energy`;
  const bodyId = `${ids}-body`;
  const cycleId = `${ids}-cycle`;

  const bodyChips: ReadonlyArray<{ key: BodyChip; label: string }> = [
    { key: "warmGood", label: t.bodyWarmGood },
    { key: "coldHands", label: t.bodyColdHands },
    { key: "coldBelly", label: t.bodyColdBelly },
    { key: "bloated", label: t.bodyBloated },
    { key: "poorSleep", label: t.bodyPoorSleep },
  ];
  const cycleOptions: ReadonlyArray<{ value: CycleSignal; label: string }> = [
    { value: "none", label: t.cycleNone },
    { value: "cramps", label: t.cycleCramps },
    { value: "spotting", label: t.cycleSpotting },
    { value: "natural_period", label: t.cyclePeriod },
  ];

  return (
    <div className="flex flex-col gap-3">
      <Section
        labelId={hanYakId}
        label={variant === "today" ? t.hanYakLabel : t.hanYakDayLabel}
        aside={
          log.hanYakDoses === 3 ? (
            <span className="rounded-full bg-mist px-3 py-1 text-sm text-stone">{t.hanYakThree}</span>
          ) : null
        }
      >
        <ChoiceGroup
          labelledBy={hanYakId}
          value={log.hanYakDoses}
          onSelect={(value) => onSave({ hanYakDoses: value })}
          disabled={disabled}
          options={[
            { value: 0, label: t.hanYakNone },
            { value: 1, label: t.hanYakOne },
            { value: 2, label: t.hanYakTwo },
          ]}
        />
      </Section>

      <Section labelId={energyId} label={t.energyLabel}>
        <ChoiceGroup
          labelledBy={energyId}
          value={log.energyLevel}
          onSelect={(value) => onSave({ energyLevel: value })}
          disabled={disabled}
          options={[
            { value: 1, label: t.energyLow },
            { value: 2, label: t.energySteady },
            { value: 3, label: t.energyGood },
          ]}
        />
      </Section>

      <Section labelId={bodyId} label={t.bodyLabel} aside={<span className="text-xs text-stone">{t.bodyHint}</span>}>
        <div role="group" aria-labelledby={bodyId} className="flex flex-wrap gap-2">
          {bodyChips.map((chip) => {
            const on = bodyChipOn(log, chip.key);
            return (
              <ToggleChip
                key={chip.key}
                pressed={on}
                disabled={disabled}
                onToggle={() => onSave({ bodySignals: bodyChipPatch(log, chip.key, !on) })}
              >
                {chip.label}
              </ToggleChip>
            );
          })}
        </div>
      </Section>

      <Section
        labelId={cycleId}
        label={t.cycleLabel}
        aside={
          log.cycleSignal === "withdrawal_bleed" ? (
            <span className="rounded-full bg-mist px-3 py-1 text-sm text-stone">{t.cycleWithdrawal}</span>
          ) : null
        }
      >
        <ChoiceGroup
          labelledBy={cycleId}
          columns={2}
          value={log.cycleSignal}
          onSelect={(value) => onSave({ cycleSignal: value })}
          disabled={disabled}
          options={cycleOptions}
        />
      </Section>
    </div>
  );
}
