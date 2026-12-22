"use client";

import { useEffect, useState } from "react";
import { TodayResponseSchema, type DailyLog, type DailyLogPatch, type IsoDate, type TodayResponse } from "@/lib/domain/types";
import { apiJson, isUnauthorized, useLoginRedirect } from "../apiClient";
import { localIsoDate } from "../localDate";
import CheckInCard from "../CheckInCard";
import GuardrailBanner from "../GuardrailBanner";
import { useLocale, useStrings } from "../LocaleProvider";
import NoteInputBar from "../NoteInputBar";
import { PageSkeleton } from "../Skeleton";
import { StatusToast, useToast } from "../StatusToast";
import SupplementChip from "../SupplementChip";
import { useLogSaves } from "../useLogSaves";
import DayHeader from "./DayHeader";

/**
 * Today — the 10-second check-in (SPEC §7).
 *
 * Optimistic saves via useLogSaves (serialized PUTs in tap order; failures
 * snap back with a calm toast). After a cycle change or a note, a queued
 * GET /api/today reconciles header, banner and log with the server.
 * "today" is the device's local date (SPEC §4), sent as ?date= on every load.
 */
export default function TodayView() {
  const t = useStrings();
  const { locale } = useLocale();
  const redirectToLogin = useLoginRedirect();
  const { save: saveLog, overlay, enqueue } = useLogSaves();
  const { toast, show: showToast } = useToast();

  const [requestedDate, setRequestedDate] = useState<IsoDate | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [view, setView] = useState<TodayResponse | null>(null);
  const [today, setToday] = useState<IsoDate | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const date = requestedDate ?? localIsoDate();
    apiJson(`/api/today?date=${date}`, TodayResponseSchema, { signal: controller.signal })
      .then((data) => {
        setView(data);
        setLoadFailed(false);
        if (requestedDate === null) setToday(data.date);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (isUnauthorized(err)) return redirectToLogin();
        setLoadFailed(true);
      });
    return () => controller.abort();
  }, [requestedDate, reloadKey, redirectToLogin]);

  /** Queued GET /api/today: runs after every earlier save, so its row is current. */
  function reconcile(date: IsoDate) {
    enqueue(async () => {
      try {
        const data = await apiJson(`/api/today?date=${date}`, TodayResponseSchema);
        setView((current) => (current && current.date === date ? data : current));
      } catch (err) {
        if (isUnauthorized(err)) redirectToLogin();
        // Otherwise keep what we have; the next save or load reconciles.
      }
    });
  }

  function save(patch: DailyLogPatch) {
    if (!view) return;
    const date = view.date;
    saveLog(date, patch, {
      onSaved: (log) => {
        setView((current) => (current && current.date === date ? { ...current, log } : current));
        showToast("saved");
      },
      onError: (err) => (isUnauthorized(err) ? redirectToLogin() : showToast("error")),
    });
    if (patch.cycleSignal !== undefined) reconcile(date);
  }

  function onNoteSaved(log: DailyLog) {
    setView((current) => (current && current.date === log.logDate ? { ...current, log } : current));
    reconcile(log.logDate);
  }

  function selectDate(date: IsoDate) {
    setLoadFailed(false);
    setRequestedDate(date);
  }

  if (loadFailed) {
    return (
      <section role="alert" className="mt-6 flex flex-col gap-3 rounded-2xl border border-card-border bg-card p-5">
        <p className="text-charcoal">{t.today.loadError}</p>
        <div>
          <button
            type="button"
            onClick={() => {
              setLoadFailed(false);
              setReloadKey((key) => key + 1);
            }}
            className="min-h-12 rounded-xl bg-sage px-5 font-medium text-white hover:bg-sage-deep"
          >
            {t.common.retry}
          </button>
        </div>
      </section>
    );
  }

  if (!view || !today) return <PageSkeleton />;

  const switching = requestedDate !== null && view.date !== requestedDate;
  const log = overlay(view.date, view.log);
  const state = view.amenorrheaState;

  return (
    <div aria-busy={switching} className={`flex flex-col gap-3 transition-opacity ${switching ? "opacity-60" : ""}`}>
      <DayHeader
        t={t}
        locale={locale}
        date={view.date}
        today={today}
        amenorrheaState={state}
        regimenLabel={view.headerRegimenLabel}
        onSelectDate={selectDate}
        disabled={switching}
      />

      {state.guardrailLevel === "obgyn_check_nudge" && state.daysWithoutNaturalBleed !== null ? (
        <GuardrailBanner days={state.daysWithoutNaturalBleed} today={today} />
      ) : null}

      {/* "오늘 한약" only on today; past days use the plain 한약 label. */}
      <CheckInCard log={log} onSave={save} disabled={switching} variant={view.date === today ? "today" : "day"} />

      <SupplementChip
        taken={log.supplementsTaken}
        onChange={(next) => save({ supplementsTaken: next })}
        disabled={switching}
      />

      <NoteInputBar
        key={view.date}
        date={view.date}
        currentLog={log}
        onSave={save}
        onNoteSaved={onNoteSaved}
        disabled={switching}
      />

      <StatusToast toast={toast} savedText={t.today.saved} errorText={t.today.saveError} />
    </div>
  );
}
