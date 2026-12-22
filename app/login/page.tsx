import { Suspense } from "react";
import { LocaleProvider } from "@/components/LocaleProvider";
import { SkeletonBlock } from "@/components/Skeleton";
import { getLocale } from "@/lib/i18n/server";
import LoginView from "./LoginView";

/**
 * Passcode gate (SPEC §7). Public route: proxy.ts sends an already signed-in
 * device to "/". The locale cookie is request data, so the view streams in
 * behind <Suspense> with a text-free placeholder.
 */
export default function LoginPage() {
  return (
    <Suspense fallback={<LoginSkeleton />}>
      <LocalizedLogin />
    </Suspense>
  );
}

async function LocalizedLogin() {
  const locale = await getLocale();
  return (
    <LocaleProvider initialLocale={locale}>
      <LoginView />
    </LocaleProvider>
  );
}

function LoginSkeleton() {
  return (
    <div aria-busy="true" className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-4 px-6">
      <SkeletonBlock className="h-10 w-1/2" />
      <SkeletonBlock className="h-56 w-full" />
    </div>
  );
}
