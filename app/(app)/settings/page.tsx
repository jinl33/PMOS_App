import { Suspense } from "react";
import SettingsView from "@/components/settings/SettingsView";
import { PageSkeleton } from "@/components/Skeleton";
import { requirePageUserAtRequest } from "@/app/_lib/pageAuth";
import { pagePath, type SearchParamsRecord } from "../../_lib/nextPath";

/** Settings — regimens, display language, JSON export, optional reminder (SPEC §7). */
export default function SettingsPage({ searchParams }: PageProps<"/settings">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SettingsGate searchParams={searchParams} />
    </Suspense>
  );
}

async function SettingsGate({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  await requirePageUserAtRequest(pagePath("/settings", await searchParams));
  return <SettingsView />;
}
