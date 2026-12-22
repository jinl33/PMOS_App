"use client";

import { useStrings } from "@/components/LocaleProvider";

/** Calm route-level error boundary for the authenticated tabs. */
export default function AppError({ retry }: { error: unknown; retry: () => void }) {
  const t = useStrings();
  return (
    <section
      role="alert"
      className="mt-6 flex flex-col gap-3 rounded-2xl border border-card-border bg-card p-5"
    >
      <h1 className="text-lg font-semibold">{t.error.title}</h1>
      <p className="text-stone">{t.error.body}</p>
      <div>
        <button
          type="button"
          onClick={() => retry()}
          className="min-h-12 rounded-xl bg-sage px-5 font-medium text-white hover:bg-sage-deep"
        >
          {t.common.retry}
        </button>
      </div>
    </section>
  );
}
