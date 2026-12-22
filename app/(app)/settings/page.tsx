import { Suspense } from "react";
import { PageSkeleton } from "@/components/Skeleton";
import { requirePageUser } from "@/lib/auth/page";
import { pagePath, type SearchParamsRecord } from "../../_lib/nextPath";
import SettingsView from "./SettingsView";

/** Settings — language now; regimens, export and push arrive in M4 screen 5. */
export default function SettingsPage({ searchParams }: PageProps<"/settings">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SettingsGate searchParams={searchParams} />
    </Suspense>
  );
}

async function SettingsGate({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  await requirePageUser(pagePath("/settings", await searchParams));
  return <SettingsView />;
}
