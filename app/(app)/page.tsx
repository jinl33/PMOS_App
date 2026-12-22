import { Suspense } from "react";
import { PageSkeleton } from "@/components/Skeleton";
import TodayView from "@/components/today/TodayView";
import { requirePageUserAtRequest } from "@/app/_lib/pageAuth";
import { pagePath, type SearchParamsRecord } from "../_lib/nextPath";

/** Today — 10-second check-in (SPEC §7). Data loads client-side from /api/today. */
export default function TodayPage({ searchParams }: PageProps<"/">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <TodayGate searchParams={searchParams} />
    </Suspense>
  );
}

async function TodayGate({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  await requirePageUserAtRequest(pagePath("/", await searchParams));
  return <TodayView />;
}
