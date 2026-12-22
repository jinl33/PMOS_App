"use client";

import { useEffect, useMemo, useState } from "react";
import { addDays } from "@/lib/domain/dates";
import {
  LogsRangeResponseSchema,
  RegimensResponseSchema,
  TodayResponseSchema,
  type DailyLog,
  type DailyLogPatch,
  type IsoDate,
  type Regimen,
} from "@/lib/domain/types";
import { apiJson, isUnauthorized, useLoginRedirect } from "../apiClient";
import { localIsoDate } from "../localDate";
import ChoiceGroup from "../ChoiceGroup";
import { useLocale, useStrings } from "../LocaleProvider";
import PageHeading from "../PageHeading";
import RegimenSheet from "../RegimenSheet";
import { PageSkeleton } from "../Skeleton";
import { useToast } from "../StatusToast";
import TimelineGrid from "../TimelineGrid";
import { useLogSaves } from "../useLogSaves";
import DayDrawer from "./DayDrawer";
import { TimelineKey } from "./marks";

const RANGES = [14, 30, 90] as const;
type Range = (typeof RANGES)[number];
/** Logs are loaded once for the longest range; the toggle only re-slices. */
const MAX_RANGE: Range = 90;

interface TimelineData {
  today: IsoDate;
  logs: Record<IsoDate, DailyLog>;
  regimens: Regimen[];
}

/** /timeline — continuous multi-layer view (SPEC §7). */
export default function TimelineView() {
  const t = useStrings();
  const { locale } = useLocale();
  const redirectToLogin = useLoginRedirect();
  const { save, overlay } = useLogSaves();
  const { toast, show: showToast } = useToast();

  const [data, setData] = useState<TimelineData | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [range, setRange] = useState<Range>(14);
  const [selectedDate, setSelectedDate] = useState<IsoDate | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    (async () => {
      // The device's local date is "today" and the range end (SPEC §4).
      const { date: today } = await apiJson(`/api/today?date=${localIsoDate()}`, TodayResponseSchema, { signal });
      const from = addDays(today, -(MAX_RANGE - 1));
      const [logsRes, regimensRes] = await Promise.all([
        apiJson(`/api/logs?from=${from}&to=${today}`, LogsRangeResponseSchema, { signal }),
        apiJson("/api/regimens", RegimensResponseSchema, { signal }),
      ]);
      const logs: Record<IsoDate, DailyLog> = {};
      for (const log of logsRes.logs) logs[log.logDate] = log;
      setData({ today, logs, regimens: regimensRes.regimens });
      setLoadFailed(false);
    })().catch((err: unknown) => {
      if (signal.aborted) return;
      if (isUnauthorized(err)) return redirectToLogin();
      setLoadFailed(true);
    });
    return () => controller.abort();
  }, [reloadKey, redirectToLogin]);

  const days = useMemo(() => {
    if (!data) return [];
    return Array.from({ length: range }, (_, i) => addDays(data.today, i - (range - 1)));
  }, [data, range]);

  async function reloadRegimens() {
    try {
      const { regimens } = await apiJson("/api/regimens", RegimensResponseSchema);
      setData((current) => (current ? { ...current, regimens } : current));
    } catch (err) {
      if (isUnauthorized(err)) redirectToLogin();
    }
  }

  if (loadFailed) {
    return (
      <>
        <PageHeading>{t.timeline.title}</PageHeading>
        <section role="alert" className="flex flex-col gap-3 rounded-2xl border border-card-border bg-card p-5">
          <p>{t.timeline.loadError}</p>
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
      </>
    );
  }

  if (!data || days.length === 0) return <PageSkeleton />;

  const today = data.today;
  const selectedIndex = selectedDate ? days.indexOf(selectedDate) : -1;
  const index = selectedIndex >= 0 ? selectedIndex : days.length - 1;
  const drawerDate = days[index];
  const logFor = (date: IsoDate): DailyLog | undefined => {
    const base = data.logs[date];
    return base || drawerDate === date ? overlay(date, base) : undefined;
  };

  function saveDay(patch: DailyLogPatch) {
    const date = drawerDate;
    save(date, patch, {
      onSaved: (log) => {
        setData((current) => (current ? { ...current, logs: { ...current.logs, [log.logDate]: log } } : current));
        showToast("saved");
      },
      onError: (err) => (isUnauthorized(err) ? redirectToLogin() : showToast("error")),
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <PageHeading
        action={
          <div className="w-44">
            <p id="timeline-range" className="sr-only">
              {t.timeline.rangeLabel}
            </p>
            <ChoiceGroup
              labelledBy="timeline-range"
              columns={3}
              value={range}
              onSelect={setRange}
              options={RANGES.map((value) => ({ value, label: t.timeline.range(value) }))}
            />
          </div>
        }
      >
        {t.timeline.title}
      </PageHeading>

      <TimelineGrid
        t={t}
        locale={locale}
        days={days}
        logs={logFor}
        regimens={data.regimens}
        today={today}
        selected={index}
        onSelect={(i) => setSelectedDate(days[i])}
        onOpen={(i) => {
          setSelectedDate(days[i]);
          setDrawerOpen(true);
        }}
        regimenAction={
          <button
            type="button"
            onClick={() => setSheetOpen(true)}
            aria-haspopup="dialog"
            className="min-h-12 rounded-full border border-sage px-4 text-sm font-medium text-sage hover:bg-sage-soft"
          >
            {t.timeline.addSwitch}
          </button>
        }
      />

      <TimelineKey t={t} />

      <DayDrawer
        t={t}
        locale={locale}
        open={drawerOpen}
        date={drawerDate}
        log={overlay(drawerDate, data.logs[drawerDate])}
        onClose={() => setDrawerOpen(false)}
        onStep={(delta) => setSelectedDate(days[Math.min(days.length - 1, Math.max(0, index + delta))])}
        canPrev={index > 0}
        canNext={index < days.length - 1}
        onSave={saveDay}
        toast={toast}
      />

      <RegimenSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        today={today}
        regimens={data.regimens}
        onChanged={() => void reloadRegimens()}
      />
    </div>
  );
}
