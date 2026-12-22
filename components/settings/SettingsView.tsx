"use client";

import { useEffect, useId, useState } from "react";
import { RegimensResponseSchema, TodayResponseSchema, type IsoDate, type Regimen } from "@/lib/domain/types";
import { apiJson, isUnauthorized, useLoginRedirect } from "../apiClient";
import LanguageToggle from "../LanguageToggle";
import { localIsoDate } from "../localDate";
import { useLocale, useStrings } from "../LocaleProvider";
import PageHeading from "../PageHeading";
import RegimenSheet from "../RegimenSheet";
import { SkeletonBlock } from "../Skeleton";
import { StatusToast, useToast } from "../StatusToast";
import ExportCard from "./ExportCard";
import PushCard from "./PushCard";
import RegimenEditSheet from "./RegimenEditSheet";
import RegimenList from "./RegimenList";

interface RegimenData {
  today: IsoDate;
  regimens: Regimen[];
}

const CARD = "flex flex-col gap-3 rounded-2xl border border-card-border bg-card p-5";

/** /settings — regimens, display language, JSON export, optional reminder (SPEC §7). */
export default function SettingsView() {
  const t = useStrings();
  const { locale } = useLocale();
  const redirectToLogin = useLoginRedirect();
  const languageId = useId();
  const regimensId = useId();
  const { toast, show: showToast } = useToast();

  const [data, setData] = useState<RegimenData | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [editing, setEditing] = useState<Regimen | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([
      apiJson(`/api/today?date=${localIsoDate()}`, TodayResponseSchema, { signal }),
      apiJson("/api/regimens", RegimensResponseSchema, { signal }),
    ])
      .then(([today, regimens]) => {
        setData({ today: today.date, regimens: regimens.regimens });
        setLoadFailed(false);
      })
      .catch((err: unknown) => {
        if (signal.aborted) return;
        if (isUnauthorized(err)) return redirectToLogin();
        setLoadFailed(true);
      });
    return () => controller.abort();
  }, [reloadKey, redirectToLogin]);

  function onSaved(saved: Regimen) {
    setData((current) =>
      current ? { ...current, regimens: current.regimens.map((r) => (r.id === saved.id ? saved : r)) } : current,
    );
    setEditing(null);
    showToast("saved");
  }

  return (
    <div className="flex flex-col gap-4">
      <PageHeading>{t.settings.title}</PageHeading>

      <section aria-labelledby={languageId} className={CARD}>
        <h2 id={languageId} className="text-lg font-semibold">
          {t.settings.languageHeading}
        </h2>
        <p className="text-sm text-stone">{t.settings.languageHint}</p>
        <div>
          <LanguageToggle />
        </div>
      </section>

      <section aria-labelledby={regimensId} className={CARD}>
        <h2 id={regimensId} className="text-lg font-semibold">
          {t.settings.regimensHeading}
        </h2>
        <p className="text-sm text-stone">{t.settings.regimensHint}</p>
        {data ? (
          <>
            <RegimenList
              t={t}
              locale={locale}
              regimens={data.regimens}
              today={data.today}
              onEdit={setEditing}
              labelledBy={regimensId}
            />
            <button
              type="button"
              onClick={() => setSheetOpen(true)}
              aria-haspopup="dialog"
              className="min-h-12 rounded-xl border border-sage px-4 font-medium text-sage hover:bg-sage-soft"
            >
              {t.timeline.addSwitch}
            </button>
          </>
        ) : loadFailed ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-stone">{t.settings.loadError}</p>
            <button
              type="button"
              onClick={() => setReloadKey((key) => key + 1)}
              className="min-h-12 rounded-xl border border-card-border bg-card px-4 font-medium text-charcoal hover:border-sage/50"
            >
              {t.common.retry}
            </button>
          </div>
        ) : (
          <div aria-busy="true" className="flex flex-col gap-2">
            <SkeletonBlock className="h-14" />
            <SkeletonBlock className="h-14" />
          </div>
        )}
      </section>

      <ExportCard />
      <PushCard />

      {data ? (
        <>
          <RegimenEditSheet regimen={editing} today={data.today} onClose={() => setEditing(null)} onSaved={onSaved} />
          <RegimenSheet
            open={sheetOpen}
            onClose={() => setSheetOpen(false)}
            today={data.today}
            regimens={data.regimens}
            onChanged={() => setReloadKey((key) => key + 1)}
          />
        </>
      ) : null}

      <StatusToast toast={toast} savedText={t.settings.regimenSaved} errorText={t.settings.regimenSaveError} />
    </div>
  );
}
