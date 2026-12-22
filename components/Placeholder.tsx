"use client";

import { useStrings } from "./LocaleProvider";
import PageHeading from "./PageHeading";

type Section = "timeline" | "briefs";

/** Temporary tab body until its screen is built (M4 build order). */
export default function Placeholder({ section }: { section: Section }) {
  const t = useStrings();
  return (
    <>
      <PageHeading>{t[section].title}</PageHeading>
      <p className="rounded-2xl border border-card-border bg-card p-5 text-stone">{t[section].placeholder}</p>
    </>
  );
}
