"use client";

import { useEffect, useRef, useState } from "react";
import {
  DailyLogResponseSchema,
  TodayResponseSchema,
  type DailyLog,
  type DailyLogPatch,
  type IsoDate,
  type TodayResponse,
} from "@/lib/domain/types";
import { apiJson, isUnauthorized, useLoginRedirect } from "../apiClient";
import CheckInCard from "../CheckInCard";
import GuardrailBanner from "../GuardrailBanner";
import { useLocale, useStrings } from "../LocaleProvider";
import NoteInputBar from "../NoteInputBar";
import { PageSkeleton } from "../Skeleton";
import SupplementChip from "../SupplementChip";
import DayHeader from "./DayHeader";
import { applyPatch, emptyLog } from "./logPatch";

interface PendingPatch {
  id: number;
  date: IsoDate;
  patch: DailyLogPatch;
}

type Toast = { kind: "saved" | "error"; seq: number } | null;

/**
 * Today — the 10-second check-in (SPEC §7).
 *
 * Optimistic saves: a tap shows at once (pending patch overlaid on the last
 * server row), then PUT /api/logs/:date runs in a serialized queue so writes
 * land in tap order. Each PUT response replaces the server row; a failure
 * drops the pending patch (the control snaps back) with a calm toast. After a
 * cycle change or a note, a queued GET /api/today reconciles header, banner
 * and log with the server.
 */
export default function TodayView() {
  const t = useStrings();
  const { locale } = useLocale();
  const redirectToLogin = useLoginRedirect();

  const [requestedDate, setRequestedDate] = useState<IsoDate | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [view, setView] = useState<TodayResponse | null>(null);
  const [serverToday, setServerToday] = useState<IsoDate | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [pending, setPending] = useState<PendingPatch[]>([]);
  const [toast, setToast] = useState<Toast>(null);

  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const seqRef = useRef(0);
  const toastTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    const url = requestedDate ? `/api/today?date=${requestedDate}` : "/api/today";
    apiJson(url, TodayResponseSchema, { signal: controller.signal })
      .then((data) => {
        setView(data);
        setLoadFailed(false);
        if (requestedDate === null) setServerToday(data.date);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (isUnauthorized(err)) return redirectToLogin();
        setLoadFailed(true);
      });
    return () => controller.abort();
  }, [requestedDate, reloadKey, redirectToLogin]);

  function showToast(kind: "saved" | "error") {
    window.clearTimeout(toastTimerRef.current);
    seqRef.current += 1;
    setToast({ kind, seq: seqRef.current });
    toastTimerRef.current = window.setTimeout(() => setToast(null), kind === "error" ? 4000 : 1600);
  }

  function enqueue(task: () => Promise<void>) {
    queueRef.current = queueRef.current.then(task, task);
  }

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
    seqRef.current += 1;
    const id = seqRef.current;
    setPending((list) => [...list, { id, date, patch }]);
    enqueue(async () => {
      try {
        const { log } = await apiJson(`/api/logs/${date}`, DailyLogResponseSchema, { method: "PUT", body: patch });
        setView((current) => (current && current.date === date ? { ...current, log } : current));
        showToast("saved");
      } catch (err) {
        if (isUnauthorized(err)) return redirectToLogin();
        showToast("error");
      } finally {
        setPending((list) => list.filter((item) => item.id !== id));
      }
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

  if (!view || !serverToday) return <PageSkeleton />;

  const switching = requestedDate !== null && view.date !== requestedDate;
  const log = pending
    .filter((item) => item.date === view.date)
    .reduce((acc, item) => applyPatch(acc, item.patch), view.log ?? emptyLog(view.date));
  const state = view.amenorrheaState;

  return (
    <div aria-busy={switching} className={`flex flex-col gap-3 transition-opacity ${switching ? "opacity-60" : ""}`}>
      <DayHeader
        t={t}
        locale={locale}
        date={view.date}
        serverToday={serverToday}
        amenorrheaState={state}
        regimenLabel={view.headerRegimenLabel}
        onSelectDate={selectDate}
        disabled={switching}
      />

      {state.guardrailLevel === "obgyn_check_nudge" && state.daysWithoutNaturalBleed !== null ? (
        <GuardrailBanner days={state.daysWithoutNaturalBleed} today={serverToday} />
      ) : null}

      <CheckInCard log={log} onSave={save} disabled={switching} />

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

      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--spacing-nav)+env(safe-area-inset-bottom)+0.75rem)] z-40 flex justify-center px-6 print:hidden">
        <p
          role="status"
          className={
            toast
              ? `rounded-full px-4 py-2 text-sm font-medium shadow-sm ${
                  toast.kind === "saved"
                    ? "bg-charcoal/90 text-white"
                    : "border border-terracotta/50 bg-terracotta-soft text-charcoal"
                }`
              : "sr-only"
          }
        >
          {toast ? (toast.kind === "saved" ? t.today.saved : t.today.saveError) : ""}
        </p>
      </div>
    </div>
  );
}
