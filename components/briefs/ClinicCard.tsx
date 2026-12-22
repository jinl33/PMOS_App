"use client";

import { useId, useState } from "react";
import type { ClinicBriefRequest, ClinicBriefType, IsoDate, Language } from "@/lib/domain/types";
import ChoiceGroup from "../ChoiceGroup";
import { localIsoDate } from "../localDate";
import { useLocale, useStrings } from "../LocaleProvider";
import {
  BriefCardFrame,
  BriefOutput,
  BriefStatusLine,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  useCopy,
  useLanguageName,
  useWindowRange,
} from "./BriefParts";
import { useBriefRequest } from "./useBriefRequest";

type Lookback = ClinicBriefRequest["lookbackDays"];
const LOOKBACKS: readonly Lookback[] = [30, 60, 90];
const LANGUAGES: readonly Language[] = ["ko", "en"];

/**
 * Action card for one clinic brief (SPEC §7): lookback 30/60/90 and output
 * language, generated only on a button press. The rendered brief keeps the
 * deterministic summary table on top; Copy Markdown copies the stored
 * contentMd as-is, and Print / Save PDF prints this brief alone.
 */
export default function ClinicCard({
  briefType,
  today,
  printHidden,
  onGenerated,
  onPrint,
}: {
  briefType: ClinicBriefType;
  today: IsoDate | null;
  printHidden: boolean;
  onGenerated: () => void;
  onPrint: () => void;
}) {
  const t = useStrings();
  const { locale } = useLocale();
  const headingId = useId();
  const lookbackLabelId = useId();
  const languageLabelId = useId();
  const windowRange = useWindowRange();
  const languageName = useLanguageName();
  const { status, result, request } = useBriefRequest<ClinicBriefRequest>("/api/briefs/clinic");
  const { state: copyState, copy, reset: resetCopy } = useCopy();

  const hanuiwon = briefType === "hanuiwon_visit";
  const heading = hanuiwon ? t.briefs.hanuiwonHeading : t.briefs.obgynHeading;
  const [lookback, setLookback] = useState<Lookback>(hanuiwon ? 30 : 90);
  // null = follow the UI language until the person picks one here.
  const [pickedLanguage, setPickedLanguage] = useState<Language | null>(null);
  const language = pickedLanguage ?? locale;
  const loading = status === "loading";

  async function run(body: ClinicBriefRequest) {
    resetCopy();
    if (await request(body)) onGenerated();
  }

  function prepare() {
    const body: ClinicBriefRequest = { briefType, lookbackDays: lookback, language, dateTo: today ?? localIsoDate() };
    void run(body);
  }

  function regenerate() {
    if (!result) return;
    // Same window and language as the brief on screen, rebuilt fresh.
    void run({ ...result.body, forceRegenerate: true });
  }

  const message = loading
    ? t.briefs.preparing
    : status === "error"
      ? t.briefs.error
      : copyState === "copied"
        ? t.briefs.copied
        : copyState === "failed"
          ? t.briefs.copyFailed
          : "";
  const warn = !loading && (status === "error" || copyState === "failed");

  return (
    <BriefCardFrame labelledBy={headingId} printHidden={printHidden}>
      <div className="flex flex-col gap-1 print:hidden">
        <h2 id={headingId} className="text-lg font-semibold text-charcoal">
          {heading}
        </h2>
        <p className="text-sm text-stone">{hanuiwon ? t.briefs.hanuiwonHint : t.briefs.obgynHint}</p>
      </div>

      <div className="flex flex-col gap-3 print:hidden">
        <div className="flex flex-col gap-1.5">
          <p id={lookbackLabelId} className="text-sm font-medium text-charcoal">
            {t.briefs.lookbackLabel}
          </p>
          <ChoiceGroup
            labelledBy={lookbackLabelId}
            options={LOOKBACKS.map((n) => ({ value: n, label: t.briefs.lookbackOption(n) }))}
            value={lookback}
            onSelect={setLookback}
            disabled={loading}
            columns={3}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <p id={languageLabelId} className="text-sm font-medium text-charcoal">
            {t.briefs.outputLanguageLabel}
          </p>
          <ChoiceGroup
            labelledBy={languageLabelId}
            options={LANGUAGES.map((value) => ({ value, label: languageName(value) }))}
            value={language}
            onSelect={setPickedLanguage}
            disabled={loading}
            columns={2}
          />
        </div>
        <button type="button" onClick={prepare} disabled={loading} className={PRIMARY_BUTTON}>
          {loading ? t.briefs.preparingButton : hanuiwon ? t.briefs.prepareHanuiwon : t.briefs.prepareObgyn}
        </button>
      </div>

      <BriefStatusLine message={message} tone={warn ? "warn" : "calm"} />

      {result ? (
        <BriefOutput
          title={heading}
          response={result.response}
          busy={loading}
          meta={t.briefs.briefMeta(
            result.body.lookbackDays,
            languageName(result.response.brief.language),
            windowRange(result.response.brief.dateFrom, result.response.brief.dateTo),
          )}
          metaPrintable={false}
          regenerate={{ label: t.briefs.regenerate, onPress: regenerate }}
          footer={
            <div className="grid grid-cols-2 gap-2 print:hidden">
              <button
                type="button"
                onClick={() => void copy(result.response.brief.contentMd)}
                disabled={loading}
                className={SECONDARY_BUTTON}
              >
                {t.briefs.copy}
              </button>
              <button type="button" onClick={onPrint} disabled={loading} className={SECONDARY_BUTTON}>
                {t.briefs.print}
              </button>
            </div>
          }
        />
      ) : null}
    </BriefCardFrame>
  );
}
