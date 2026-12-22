import { Suspense, type ReactNode } from "react";
import BottomNav from "@/components/BottomNav";
import { LocaleProvider } from "@/components/LocaleProvider";
import { AppShellSkeleton } from "@/components/Skeleton";
import { requirePageUserAtRequest } from "@/app/_lib/pageAuth";
import { getLocale } from "@/lib/i18n/server";

/**
 * Authenticated app frame: safe-area-aware 390px-first column + bottom nav.
 *
 * The session and locale cookies are request data, so the frame streams in
 * behind <Suspense>; the static shell is a text-free skeleton. The session is
 * re-checked here (never rely on proxy.ts alone) and again in every page with
 * its exact path, since layouts do not re-render on client navigation.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<AppShellSkeleton />}>
      <AuthedFrame>{children}</AuthedFrame>
    </Suspense>
  );
}

async function AuthedFrame({ children }: { children: ReactNode }) {
  await requirePageUserAtRequest();
  const locale = await getLocale();
  return (
    <LocaleProvider initialLocale={locale}>
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-safe print:min-h-0 print:max-w-none print:px-0">
        <main id="main" className="flex flex-1 flex-col px-5 pt-safe pb-nav print:p-0">
          {children}
        </main>
      </div>
      <BottomNav />
    </LocaleProvider>
  );
}
