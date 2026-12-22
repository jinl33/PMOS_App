/**
 * Language-neutral loading placeholders. They are prerendered into the static
 * shell (before the locale cookie is read), so they carry no text at all.
 */

export function SkeletonBlock({ className = "" }: { className?: string }) {
  return <div aria-hidden="true" className={`animate-pulse rounded-2xl bg-mist ${className}`} />;
}

/** Placeholder for a page body: a title line and a few calm cards. */
export function PageSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-4 pt-2">
      <SkeletonBlock className="h-8 w-2/3" />
      <SkeletonBlock className="h-28 w-full" />
      <SkeletonBlock className="h-28 w-full" />
      <SkeletonBlock className="h-20 w-full" />
    </div>
  );
}

/** Placeholder for the whole authenticated frame (page body + nav bar). */
export function AppShellSkeleton() {
  return (
    <div className="mx-auto min-h-dvh w-full max-w-md px-5 pt-safe pb-nav">
      <div className="pt-6">
        <PageSkeleton />
      </div>
      <div
        aria-hidden="true"
        className="fixed inset-x-0 bottom-0 border-t border-card-border bg-card pb-safe print:hidden"
      >
        <div className="mx-auto grid h-nav max-w-md grid-cols-4 items-center justify-items-center">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex flex-col items-center gap-1.5">
              <div className="size-6 rounded-full bg-mist" />
              <div className="h-2 w-10 rounded-full bg-mist" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
