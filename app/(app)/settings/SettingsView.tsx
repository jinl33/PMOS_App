"use client";

import LanguageToggle from "@/components/LanguageToggle";
import { useStrings } from "@/components/LocaleProvider";
import PageHeading from "@/components/PageHeading";

export default function SettingsView() {
  const t = useStrings();
  return (
    <>
      <PageHeading>{t.settings.title}</PageHeading>
      <section
        aria-labelledby="settings-language"
        className="flex flex-col gap-3 rounded-2xl border border-card-border bg-card p-5"
      >
        <h2 id="settings-language" className="text-lg font-semibold">
          {t.settings.languageHeading}
        </h2>
        <p className="text-sm text-stone">{t.settings.languageHint}</p>
        <div>
          <LanguageToggle />
        </div>
      </section>
      <p className="mt-4 rounded-2xl border border-card-border bg-card p-5 text-stone">{t.settings.placeholder}</p>
    </>
  );
}
