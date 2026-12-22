"use client";

import type { Dictionary } from "@/lib/i18n/strings";
import { useStrings } from "./LocaleProvider";
import PageHeading from "./PageHeading";

type Section = "timeline" | "briefs";

/** Temporary tab body until its screen is built (M4 build order). */
export default function Placeholder({ section }: { section: Section | "home" }) {
  const t: Dictionary = useStrings();
  const title = section === "home" ? t.nav.today : t[section].title;
  return (
    <>
      <PageHeading>{title}</PageHeading>
      <p className="rounded-2xl border border-card-border bg-card p-5 text-stone">{t[section].placeholder}</p>
    </>
  );
}
