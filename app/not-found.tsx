import Link from "next/link";
import { Suspense } from "react";
import { LocaleProvider } from "@/components/LocaleProvider";
import { SkeletonBlock } from "@/components/Skeleton";
import { getLocale } from "@/lib/i18n/server";
import { strings } from "@/lib/i18n/strings";

/**
 * Calm 404 in the saved display language. The language cookie is request
 * data, so the text streams in behind <Suspense> with a text-free placeholder
 * (same pattern as /login). LocaleProvider sets <html lang> to the shown
 * language after hydration, as on every other screen. No DB read, so no
 * session check is needed.
 */
export default function NotFound() {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-6 pt-safe pb-safe">
      <Suspense fallback={<NotFoundSkeleton />}>
        <LocalizedNotFound />
      </Suspense>
    </div>
  );
}

async function LocalizedNotFound() {
  const locale = await getLocale();
  const t = strings[locale];
  return (
    <LocaleProvider initialLocale={locale}>
      <section lang={locale} className="flex flex-col gap-4 rounded-2xl border border-card-border bg-card p-6">
        <h1 className="text-xl font-semibold text-charcoal">{t.notFound.title}</h1>
        <p className="text-stone">{t.notFound.body}</p>
        <Link
          href="/"
          className="inline-flex min-h-12 items-center justify-center rounded-xl bg-sage px-5 font-medium text-white hover:bg-sage-deep"
        >
          {t.notFound.backToday}
        </Link>
      </section>
    </LocaleProvider>
  );
}

function NotFoundSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-4">
      <SkeletonBlock className="h-8 w-2/3" />
      <SkeletonBlock className="h-32 w-full" />
    </div>
  );
}
