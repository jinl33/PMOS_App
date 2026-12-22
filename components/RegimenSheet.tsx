"use client";

import { useId, useState, type FormEvent } from "react";
import { addDays } from "@/lib/domain/dates";
import { isRegimenActiveOn } from "@/lib/domain/regimens";
import {
  REGIMEN_TYPES,
  RegimenResponseSchema,
  type IsoDate,
  type Regimen,
  type RegimenCreate,
  type RegimenType,
} from "@/lib/domain/types";
import { apiJson, isUnauthorized, useLoginRedirect } from "./apiClient";
import BottomSheet from "./BottomSheet";
import ChoiceGroup from "./ChoiceGroup";
import Switch from "./Switch";
import { formatIsoDate } from "./format";
import { useLocale, useStrings } from "./LocaleProvider";

type ErrorKey = "errorName" | "errorDates" | "errorSwitchDate" | "errorSave" | "errorPartial";

const inputClass =
  "min-h-12 w-full rounded-xl border border-card-border bg-alabaster px-3 text-base outline-none focus:border-sage focus:bg-card";

/**
 * "+ Add / Switch Regimen" sheet (SPEC §7). Add = POST /api/regimens.
 * Switch = POST the new regimen, then PATCH the chosen active one with
 * endedAt = (new start − 1 day). There is no delete.
 */
export default function RegimenSheet({
  open,
  onClose,
  today,
  regimens,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  today: IsoDate;
  regimens: readonly Regimen[];
  onChanged: () => void;
}) {
  const t = useStrings();
  return (
    <BottomSheet open={open} onClose={onClose} title={t.regimenSheet.title}>
      <RegimenForm today={today} regimens={regimens} onChanged={onChanged} onDone={onClose} />
    </BottomSheet>
  );
}

function RegimenForm({
  today,
  regimens,
  onChanged,
  onDone,
}: {
  today: IsoDate;
  regimens: readonly Regimen[];
  onChanged: () => void;
  onDone: () => void;
}) {
  const t = useStrings();
  const s = t.regimenSheet;
  const { locale } = useLocale();
  const redirectToLogin = useLoginRedirect();
  const ids = useId();

  const active = regimens.filter((regimen) => isRegimenActiveOn(regimen, today)).reverse();
  const [mode, setMode] = useState<"add" | "switch">("add");
  const [closeId, setCloseId] = useState<string | null>(active[0]?.id ?? null);
  const [type, setType] = useState<RegimenType>("han_yak");
  const [name, setName] = useState("");
  const [startedAt, setStartedAt] = useState<string>(today);
  const [endedAt, setEndedAt] = useState<string>("");
  const [isPill, setIsPill] = useState(false);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [saving, setSaving] = useState(false);
  // Set when the new regimen was created but closing the previous one failed:
  // Save then retries only that PATCH, so a regimen is never created twice.
  const [pendingClose, setPendingClose] = useState<{ id: string; endedAt: IsoDate } | null>(null);

  const closing = mode === "switch" ? (active.find((regimen) => regimen.id === closeId) ?? null) : null;
  const validStart = /^\d{4}-\d{2}-\d{2}$/.test(startedAt);

  function chooseClose(id: string) {
    setCloseId(id);
    const regimen = active.find((item) => item.id === id);
    if (regimen) setType(regimen.type);
  }

  /** PATCH endedAt on the regimen being replaced. On failure, remember it for a retry. */
  async function closePrevious(target: { id: string; endedAt: IsoDate }): Promise<boolean> {
    try {
      await apiJson(`/api/regimens/${target.id}`, RegimenResponseSchema, {
        method: "PATCH",
        body: { endedAt: target.endedAt },
      });
      setPendingClose(null);
      return true;
    } catch (err) {
      if (isUnauthorized(err)) {
        redirectToLogin();
        return false;
      }
      setPendingClose(target);
      setError("errorPartial");
      return false;
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (pendingClose) {
      setSaving(true);
      setError(null);
      const closed = await closePrevious(pendingClose);
      setSaving(false);
      if (closed) {
        onChanged();
        onDone();
      }
      return;
    }
    const label = name.trim();
    if (!label) return setError("errorName");
    if (!validStart) return setError("errorDates");
    if (mode === "add" && endedAt && endedAt < startedAt) return setError("errorDates");
    if (closing && startedAt <= closing.startedAt) return setError("errorSwitchDate");

    const body: RegimenCreate = {
      type,
      label,
      startedAt,
      endedAt: mode === "add" && endedAt ? endedAt : null,
      isBaselinePillStop: type === "western_med" && isPill,
    };
    setSaving(true);
    setError(null);
    try {
      await apiJson("/api/regimens", RegimenResponseSchema, { method: "POST", body });
    } catch (err) {
      setSaving(false);
      if (isUnauthorized(err)) return redirectToLogin();
      return setError("errorSave");
    }
    if (closing && !(await closePrevious({ id: closing.id, endedAt: addDays(startedAt, -1) }))) {
      onChanged();
      setSaving(false);
      return;
    }
    onChanged();
    onDone();
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5" noValidate>
      {/* Locked while only the close-previous retry is left. */}
      <fieldset disabled={pendingClose !== null} className="contents">
      {active.length > 0 ? (
        <fieldset className="flex flex-col gap-2">
          <legend id={`${ids}-mode`} className="mb-2 text-sm font-semibold">
            {s.modeLabel}
          </legend>
          <ChoiceGroup
            labelledBy={`${ids}-mode`}
            columns={2}
            value={mode}
            onSelect={setMode}
            options={[
              { value: "add", label: s.modeAdd },
              { value: "switch", label: s.modeSwitch },
            ]}
          />
        </fieldset>
      ) : null}

      {mode === "switch" && active.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p id={`${ids}-close`} className="text-sm font-semibold">
            {s.switchFromLabel}
          </p>
          <ChoiceGroup
            labelledBy={`${ids}-close`}
            columns={1}
            value={closeId}
            onSelect={chooseClose}
            options={active.map((regimen) => ({ value: regimen.id, label: regimen.label }))}
          />
          {closing && validStart && startedAt > closing.startedAt ? (
            <p className="text-sm text-stone">
              {s.switchHint(formatIsoDate(addDays(startedAt, -1), locale, { month: "long", day: "numeric" }))}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <p id={`${ids}-type`} className="text-sm font-semibold">
          {s.typeLabel}
        </p>
        <ChoiceGroup
          labelledBy={`${ids}-type`}
          columns={2}
          value={type}
          onSelect={setType}
          options={REGIMEN_TYPES.map((value) => ({ value, label: t.regimenTypes[value] }))}
        />
      </div>

      {type === "western_med" ? (
        <div className="flex items-start justify-between gap-3 rounded-2xl border border-card-border bg-card p-3">
          <div>
            <p id={`${ids}-pill`} className="text-sm font-semibold">
              {s.pillLabel}
            </p>
            <p className="text-xs text-stone">{s.pillHint}</p>
          </div>
          <Switch checked={isPill} labelledBy={`${ids}-pill`} onToggle={() => setIsPill((value) => !value)} />
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <label htmlFor={`${ids}-name`} className="text-sm font-semibold">
          {s.nameLabel}
        </label>
        <input
          id={`${ids}-name`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          placeholder={s.namePlaceholder}
          className={inputClass}
        />
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor={`${ids}-start`} className="text-sm font-semibold">
          {s.startLabel}
        </label>
        <input
          id={`${ids}-start`}
          type="date"
          value={startedAt}
          max={today}
          onChange={(e) => setStartedAt(e.target.value)}
          className={inputClass}
        />
      </div>

      {mode === "add" ? (
        <div className="flex flex-col gap-2">
          <label htmlFor={`${ids}-end`} className="text-sm font-semibold">
            {s.endLabel}
          </label>
          <input
            id={`${ids}-end`}
            type="date"
            value={endedAt}
            min={validStart ? startedAt : undefined}
            max={today}
            onChange={(e) => setEndedAt(e.target.value)}
            aria-describedby={`${ids}-end-hint`}
            className={inputClass}
          />
          <p id={`${ids}-end-hint`} className="text-xs text-stone">
            {s.endHint}
          </p>
        </div>
      ) : null}

      </fieldset>

      {error ? (
        <p role="alert" className="rounded-xl border border-terracotta/40 bg-terracotta-soft px-3 py-2 text-sm text-charcoal">
          {s[error]}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={saving}
        className="min-h-14 rounded-2xl bg-sage px-4 text-base font-semibold text-white hover:bg-sage-deep disabled:opacity-50"
      >
        {saving ? s.saving : s.save}
      </button>
    </form>
  );
}
