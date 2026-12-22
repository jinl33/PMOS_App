"use client";

import { useId, useState, type FormEvent } from "react";
import {
  RegimenResponseSchema,
  type IsoDate,
  type Regimen,
  type RegimenPatch,
} from "@/lib/domain/types";
import { apiJson, isUnauthorized, useLoginRedirect } from "../apiClient";
import BottomSheet from "../BottomSheet";
import { useStrings } from "../LocaleProvider";
import Switch from "../Switch";

const inputClass =
  "min-h-12 w-full rounded-xl border border-card-border bg-alabaster px-3 text-base outline-none focus:border-sage focus:bg-card";

const MAX_TAGS = 12;
const MAX_TAG_CHARS = 40;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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

type ErrorKey = "errorName" | "errorDates" | "errorTags" | "errorSave";

/**
 * Edit one regimen (PATCH /api/regimens/:id). Only changed fields are sent.
 * There is no delete: a regimen closes by getting an end date.
 */
export default function RegimenEditSheet({
  regimen,
  today,
  onClose,
  onSaved,
}: {
  regimen: Regimen | null;
  today: IsoDate;
  onClose: () => void;
  onSaved: (regimen: Regimen) => void;
}) {
  const t = useStrings();
  return (
    <BottomSheet open={regimen !== null} onClose={onClose} title={t.regimenEdit.title}>
      {regimen ? <EditForm key={regimen.id} regimen={regimen} today={today} onSaved={onSaved} /> : null}
    </BottomSheet>
  );
}

function EditForm({ regimen, today, onSaved }: { regimen: Regimen; today: IsoDate; onSaved: (regimen: Regimen) => void }) {
  const t = useStrings();
  const e = t.regimenEdit;
  const redirectToLogin = useLoginRedirect();
  const ids = useId();

  const [label, setLabel] = useState(regimen.label);
  const [clinic, setClinic] = useState(regimen.clinicName ?? "");
  const [tagsText, setTagsText] = useState(regimen.focusTags.join(", "));
  const [notes, setNotes] = useState(regimen.notes ?? "");
  const [startedAt, setStartedAt] = useState<string>(regimen.startedAt);
  const [ongoing, setOngoing] = useState(regimen.endedAt === null);
  const [endedAt, setEndedAt] = useState<string>(regimen.endedAt ?? today);
  const [isPill, setIsPill] = useState(regimen.isBaselinePillStop);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [saving, setSaving] = useState(false);

  function buildPatch(): RegimenPatch | ErrorKey {
    const name = label.trim();
    if (!name) return "errorName";
    if (!DATE_RE.test(startedAt)) return "errorDates";
    if (!ongoing && (!DATE_RE.test(endedAt) || endedAt < startedAt)) return "errorDates";
    const tags = parseTags(tagsText);
    if (tags.length > MAX_TAGS || tags.some((tag) => tag.length > MAX_TAG_CHARS)) return "errorTags";

    const patch: RegimenPatch = {};
    if (name !== regimen.label) patch.label = name;
    const clinicName = clinic.trim() || null;
    if (clinicName !== regimen.clinicName) patch.clinicName = clinicName;
    if (tags.join("\n") !== regimen.focusTags.join("\n")) patch.focusTags = tags;
    const note = notes.trim() ? notes : null;
    if (note !== regimen.notes) patch.notes = note;
    if (startedAt !== regimen.startedAt) patch.startedAt = startedAt;
    const end = ongoing ? null : endedAt;
    if (end !== regimen.endedAt) patch.endedAt = end;
    if (regimen.type === "western_med" && isPill !== regimen.isBaselinePillStop) patch.isBaselinePillStop = isPill;
    return patch;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const patch = buildPatch();
    if (typeof patch === "string") return setError(patch);
    if (Object.keys(patch).length === 0) return onSaved(regimen);

    setSaving(true);
    setError(null);
    try {
      const { regimen: saved } = await apiJson(`/api/regimens/${regimen.id}`, RegimenResponseSchema, {
        method: "PATCH",
        body: patch,
      });
      onSaved(saved);
    } catch (err) {
      setSaving(false);
      if (isUnauthorized(err)) return redirectToLogin();
      setError("errorSave");
    }
  }

  const errorText =
    error === "errorTags"
      ? e.errorTags
      : error === "errorSave"
        ? t.regimenSheet.errorSave
        : error
          ? t.regimenSheet[error]
          : null;

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5" noValidate>
      <div className="flex flex-col gap-1">
        <p className="text-sm font-semibold">{e.typeLabel}</p>
        <p className="text-base text-charcoal">{t.regimenTypes[regimen.type]}</p>
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor={`${ids}-name`} className="text-sm font-semibold">
          {e.nameLabel}
        </label>
        <input
          id={`${ids}-name`}
          value={label}
          onChange={(ev) => setLabel(ev.target.value)}
          maxLength={80}
          className={inputClass}
        />
      </div>

      {regimen.type === "western_med" ? (
        <div className="flex items-start justify-between gap-3 rounded-2xl border border-card-border bg-card p-3">
          <div>
            <p id={`${ids}-pill`} className="text-sm font-semibold">
              {t.regimenSheet.pillLabel}
            </p>
            <p className="text-xs text-stone">{t.regimenSheet.pillHint}</p>
          </div>
          <Switch checked={isPill} labelledBy={`${ids}-pill`} onToggle={() => setIsPill((v) => !v)} />
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <label htmlFor={`${ids}-clinic`} className="text-sm font-semibold">
          {e.clinicLabel}
        </label>
        <input
          id={`${ids}-clinic`}
          value={clinic}
          onChange={(ev) => setClinic(ev.target.value)}
          maxLength={120}
          aria-describedby={`${ids}-clinic-hint`}
          className={inputClass}
        />
        <p id={`${ids}-clinic-hint`} className="text-xs text-stone">
          {e.clinicHint}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor={`${ids}-tags`} className="text-sm font-semibold">
          {e.tagsLabel}
        </label>
        <input
          id={`${ids}-tags`}
          value={tagsText}
          onChange={(ev) => setTagsText(ev.target.value)}
          aria-describedby={`${ids}-tags-hint`}
          className={inputClass}
        />
        <p id={`${ids}-tags-hint`} className="text-xs text-stone">
          {e.tagsHint}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor={`${ids}-start`} className="text-sm font-semibold">
          {e.startLabel}
        </label>
        <input
          id={`${ids}-start`}
          type="date"
          value={startedAt}
          max={today}
          onChange={(ev) => setStartedAt(ev.target.value)}
          className={inputClass}
        />
      </div>

      <div className="flex flex-col gap-3 rounded-2xl border border-card-border bg-card p-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p id={`${ids}-ongoing`} className="text-sm font-semibold">
              {e.ongoingLabel}
            </p>
            <p className="text-xs text-stone">{e.ongoingHint}</p>
          </div>
          <Switch checked={ongoing} labelledBy={`${ids}-ongoing`} onToggle={() => setOngoing((v) => !v)} />
        </div>
        {ongoing ? null : (
          <div className="flex flex-col gap-2">
            <label htmlFor={`${ids}-end`} className="text-sm font-semibold">
              {e.endLabel}
            </label>
            <input
              id={`${ids}-end`}
              type="date"
              value={endedAt}
              min={DATE_RE.test(startedAt) ? startedAt : undefined}
              max={today}
              onChange={(ev) => setEndedAt(ev.target.value)}
              className={inputClass}
            />
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor={`${ids}-notes`} className="text-sm font-semibold">
          {e.notesLabel}
        </label>
        <textarea
          id={`${ids}-notes`}
          value={notes}
          onChange={(ev) => setNotes(ev.target.value)}
          maxLength={1000}
          rows={3}
          className="field-sizing-content max-h-48 min-h-24 w-full resize-none rounded-xl border border-card-border bg-alabaster px-3 py-3 text-base leading-snug outline-none focus:border-sage focus:bg-card"
        />
      </div>

      {errorText ? (
        <p role="alert" className="rounded-xl border border-terracotta/40 bg-terracotta-soft px-3 py-2 text-sm text-charcoal">
          {errorText}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={saving}
        className="min-h-14 rounded-2xl bg-sage px-4 text-base font-semibold text-white hover:bg-sage-deep disabled:opacity-50"
      >
        {saving ? t.regimenSheet.saving : t.regimenSheet.save}
      </button>
    </form>
  );
}
