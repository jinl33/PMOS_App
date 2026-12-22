import { Suspense } from "react";
import { PageSkeleton } from "@/components/Skeleton";
import { requirePageUserAtRequest } from "@/app/_lib/pageAuth";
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
  await requirePageUserAtRequest(pagePath("/settings", await searchParams));
  return <SettingsView />;
}
