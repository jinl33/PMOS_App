"use client";

import { useId } from "react";
import type { IsoDate, WeeklyBriefRequest } from "@/lib/domain/types";
import { localIsoDate } from "../localDate";
import { useLocale, useStrings } from "../LocaleProvider";
import { BriefCardFrame, BriefOutput, BriefStatusLine, PRIMARY_BUTTON, useWindowRange } from "./BriefParts";
import { useBriefRequest } from "./useBriefRequest";

/**
 * Top card: the weekly reflection (SPEC §7). Generated only on a button press
 * in the current UI language; after the first one, "Refresh" asks for a fresh
 * reflection (forceRegenerate).
 */
export default function WeeklyCard({
  today,
  printHidden,
  onGenerated,
}: {
  today: IsoDate | null;
  printHidden: boolean;
  onGenerated: () => void;
}) {
  const t = useStrings();
  const { locale } = useLocale();
  const headingId = useId();
  const windowRange = useWindowRange();
  const { status, result, request } = useBriefRequest<WeeklyBriefRequest>("/api/briefs/weekly");
  const loading = status === "loading";

  async function prepare() {
    const body: WeeklyBriefRequest = { language: locale, dateTo: today ?? localIsoDate() };
    if (result) body.forceRegenerate = true;
    if (await request(body)) onGenerated();
  }

  const message = loading ? t.briefs.preparing : status === "error" ? t.briefs.error : "";

  return (
    <BriefCardFrame labelledBy={headingId} printHidden={printHidden}>
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-lg font-semibold text-charcoal">
          {t.briefs.weeklyHeading}
        </h2>
        {result ? null : <p className="text-sm text-stone">{t.briefs.weeklyHint}</p>}
      </div>

      {result ? (
        <BriefOutput
          title={t.briefs.weeklyHeading}
          response={result.response}
          busy={loading}
          meta={windowRange(result.response.brief.dateFrom, result.response.brief.dateTo)}
          metaPrintable
        />
      ) : null}

      <BriefStatusLine message={message} tone={status === "error" ? "warn" : "calm"} />

      <button type="button" onClick={prepare} disabled={loading} className={`${PRIMARY_BUTTON} print:hidden`}>
        {loading ? t.briefs.preparingButton : result ? t.briefs.weeklyRefresh : t.briefs.weeklyPrepare}
      </button>
    </BriefCardFrame>
  );
}
