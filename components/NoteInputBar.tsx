"use client";

import { useId, useState, type FormEvent } from "react";
import {
  ParseNoteResponseSchema,
  RAW_NOTE_MAX_CHARS,
  RAW_NOTE_STORED_MAX_CHARS,
  type DailyLog,
  type DailyLogPatch,
  type IsoDate,
} from "@/lib/domain/types";
import { ApiRequestError, apiJson, isUnauthorized, useLoginRedirect } from "./apiClient";
import { useLocale, useStrings } from "./LocaleProvider";
import { supplementLabel } from "./SupplementChip";
import ToggleChip from "./ToggleChip";
import { buildParsedChips, chipLabel, chipPatch, type ParsedChip } from "./today/parsedChips";

/** Start of the server's RAW_NOTE_FULL_MESSAGE (lib/server/repo/logs.ts). */
const NOTE_FULL_MESSAGE_PREFIX = "This day's note is full";

/**
 * True only for the "stored note is full" 400: a validation_error whose message
 * is the server's full-note message, or whose append would overflow the stored
 * cap. Any other 400 is a generic send error.
 */
function isNoteFullError(err: unknown, storedNote: string | null, note: string): boolean {
  if (!(err instanceof ApiRequestError) || err.status !== 400 || err.code !== "validation_error") return false;
  if (err.serverMessage?.startsWith(NOTE_FULL_MESSAGE_PREFIX)) return true;
  const stored = storedNote?.trim() ? storedNote.length + 1 : 0;
  return stored + note.length > RAW_NOTE_STORED_MAX_CHARS;
}

type Status = "idle" | "sending" | "parsed" | "nothing" | "fallback" | "confirmed" | "noteFull" | "error";

/**
 * 1-line brain dump (SPEC §1, §7): POST /api/parse-note appends the note to the
 * day and extracts fields. Parsed fields come back as chips the user can turn
 * off (restores the earlier value) or confirm with ✓. On an LLM fallback the
 * note is still saved and a calm message shows. If nothing was saved (note
 * full, network), the text stays in the input.
 */
export default function NoteInputBar({
  date,
  currentLog,
  onSave,
  onNoteSaved,
  disabled,
}: {
  date: IsoDate;
  currentLog: DailyLog;
  onSave: (patch: DailyLogPatch) => void;
  onNoteSaved: (log: DailyLog) => void;
  disabled: boolean;
}) {
  const t = useStrings();
  const { locale } = useLocale();
  const redirectToLogin = useLoginRedirect();
  const inputId = useId();
  const [text, setText] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [chips, setChips] = useState<ParsedChip[]>([]);

  const sending = status === "sending";
  const canSubmit = text.trim().length > 0 && !sending && !disabled;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    const before = currentLog;
    const note = text.trim();
    setStatus("sending");
    setChips([]);
    try {
      const res = await apiJson("/api/parse-note", ParseNoteResponseSchema, {
        method: "POST",
        body: { logDate: date, rawNote: note, language: locale },
      });
      onNoteSaved(res.log);
      setText("");
      if (res.status === "fallback") {
        setStatus("fallback");
        return;
      }
      const next = buildParsedChips(res.appliedFields, before, res.log);
      setChips(next);
      setStatus(next.length > 0 ? "parsed" : "nothing");
    } catch (err) {
      if (isUnauthorized(err)) {
        redirectToLogin();
        return;
      }
      // Nothing was saved: keep the text where it is.
      setStatus(isNoteFullError(err, before.rawNote, note) ? "noteFull" : "error");
    }
  }

  function toggleChip(chip: ParsedChip) {
    onSave(chipPatch(chip, !chip.active, currentLog));
    setChips((list) => list.map((item) => (item.key === chip.key ? { ...item, active: !item.active } : item)));
  }

  function confirm() {
    onSave({ userVerified: true });
    setChips([]);
    setStatus("confirmed");
  }

  const message =
    status === "sending"
      ? t.note.submitting
      : status === "parsed"
        ? t.note.parsedHeading
        : status === "fallback"
          ? t.note.fallback
          : status === "nothing"
            ? t.note.nothingParsed
            : status === "confirmed"
              ? t.note.confirmed
              : status === "noteFull"
                ? t.note.noteFull
                : status === "error"
                  ? t.note.sendError
                  : "";
  const calmWarning = status === "noteFull" || status === "error";

  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-card-border bg-card p-4">
      <form onSubmit={onSubmit} className="flex flex-col gap-2">
        <label htmlFor={inputId} className="text-base font-semibold text-charcoal">
          {t.note.label}
        </label>
        <div className="flex items-end gap-2">
          <textarea
            id={inputId}
            rows={1}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (status === "noteFull" || status === "error") setStatus("idle");
            }}
            readOnly={sending}
            disabled={disabled}
            maxLength={RAW_NOTE_MAX_CHARS}
            placeholder={t.note.placeholder}
            className="field-sizing-content max-h-40 min-h-12 min-w-0 flex-1 resize-none rounded-xl border border-card-border bg-alabaster px-3 py-3 text-base leading-snug outline-none placeholder:text-stone/80 focus:border-sage focus:bg-card"
          />
          <button
            type="submit"
            disabled={!canSubmit}
            className="min-h-12 shrink-0 rounded-xl bg-sage px-4 font-medium text-white hover:bg-sage-deep disabled:opacity-50"
          >
            {t.note.submit}
          </button>
        </div>
      </form>

      <p
        role="status"
        className={
          message && status !== "parsed"
            ? calmWarning
              ? "rounded-xl border border-terracotta/40 bg-terracotta-soft px-3 py-2 text-sm text-charcoal"
              : "text-sm text-stone"
            : "sr-only"
        }
      >
        {message}
      </p>

      {status === "parsed" && chips.length > 0 ? (
        <div className="flex flex-col gap-3 rounded-xl bg-alabaster p-3">
          <div>
            <h3 className="text-sm font-semibold text-charcoal">{t.note.parsedHeading}</h3>
            <p className="text-xs text-stone">{t.note.parsedHint}</p>
          </div>
          <div role="group" aria-label={t.note.parsedHeading} className="flex flex-wrap gap-2">
            {chips.map((chip) => (
              <ToggleChip key={chip.key} pressed={chip.active} onToggle={() => toggleChip(chip)} disabled={disabled}>
                {chipLabel(t, chip, (name) => supplementLabel(t, name))}
              </ToggleChip>
            ))}
          </div>
          <div>
            <button
              type="button"
              onClick={confirm}
              disabled={disabled}
              className="min-h-12 rounded-xl border border-sage px-4 font-medium text-sage hover:bg-sage-soft disabled:opacity-50"
            >
              {t.note.confirm}
            </button>
          </div>
        </div>
      ) : null}

      {currentLog.rawNote ? (
        <div className="flex flex-col gap-1 border-t border-card-border pt-3">
          <h3 className="text-sm font-semibold text-stone">{t.note.savedNotesHeading}</h3>
          <ul className="flex flex-col gap-1">
            {currentLog.rawNote
              .split("\n")
              .filter((line) => line.trim() !== "")
              .map((line, index) => (
                <li key={index} className="text-[0.95rem] whitespace-pre-wrap text-charcoal">
                  {line}
                </li>
              ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
