"use client";

import { useCallback, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { TodayResponseSchema, type BriefType, type TodayResponse } from "@/lib/domain/types";
import { apiJson, isUnauthorized, useLoginRedirect } from "../apiClient";
import { localIsoDate } from "../localDate";
import { useStrings } from "../LocaleProvider";
import PageHeading from "../PageHeading";
import ClinicCard from "./ClinicCard";
import WeeklyCard from "./WeeklyCard";

/**
 * /briefs — weekly reflection + clinic visit briefs (SPEC §7). Page load only
 * reads /api/today for the device's local date (the window end, SPEC §4) and
 * the soft_info note; every brief is generated from a button press.
 *
 * Print: the brief printed last (or generated last) is the only card that
 * prints, without its controls; nav, headings and other cards are hidden.
 */
export default function BriefsView() {
  const t = useStrings();
  const redirectToLogin = useLoginRedirect();
  const [today, setToday] = useState<TodayResponse | null>(null);
  const [printTarget, setPrintTarget] = useState<BriefType | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    apiJson(`/api/today?date=${localIsoDate()}`, TodayResponseSchema, { signal: controller.signal })
      .then(setToday)
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (isUnauthorized(err)) redirectToLogin();
        // Anything else: briefs still work (the cards send the local date); the note just stays hidden.
      });
    return () => controller.abort();
  }, [redirectToLogin]);

  const printBrief = useCallback((target: BriefType) => {
    flushSync(() => setPrintTarget(target));
    window.print();
  }, []);

  const hiddenInPrint = (target: BriefType) => printTarget !== null && printTarget !== target;
  const state = today?.amenorrheaState;
  const softInfoDays =
    state?.guardrailLevel === "soft_info" && state.countSuppressedReason === null ? state.daysWithoutNaturalBleed : null;
  const date = today?.date ?? null;

  return (
    <div className="flex flex-col gap-4">
      <div className={printTarget !== null ? "print:hidden" : undefined}>
        <PageHeading>{t.briefs.title}</PageHeading>
      </div>

      {softInfoDays !== null ? (
        <section
          aria-label={t.briefs.softInfoLabel}
          className="rounded-2xl border border-card-border bg-mist px-4 py-3 text-sm leading-relaxed text-charcoal print:hidden"
        >
          {t.briefs.softInfo(softInfoDays)}
        </section>
      ) : null}

      <WeeklyCard
        today={date}
        printHidden={hiddenInPrint("weekly_reflection")}
        onGenerated={() => setPrintTarget("weekly_reflection")}
      />
      <ClinicCard
        briefType="hanuiwon_visit"
        today={date}
        printHidden={hiddenInPrint("hanuiwon_visit")}
        onGenerated={() => setPrintTarget("hanuiwon_visit")}
        onPrint={() => printBrief("hanuiwon_visit")}
      />
      <ClinicCard
        briefType="obgyn_visit"
        today={date}
        printHidden={hiddenInPrint("obgyn_visit")}
        onGenerated={() => setPrintTarget("obgyn_visit")}
        onPrint={() => printBrief("obgyn_visit")}
      />
    </div>
  );
}
