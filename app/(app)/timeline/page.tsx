import { Suspense } from "react";
import { PageSkeleton } from "@/components/Skeleton";
import TimelineView from "@/components/timeline/TimelineView";
import { requirePageUser } from "@/lib/auth/page";
import { pagePath, type SearchParamsRecord } from "../../_lib/nextPath";

/** Timeline — multi-layer regimen / symptom / cycle view (SPEC §7). Data loads client-side. */
export default function TimelinePage({ searchParams }: PageProps<"/timeline">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <TimelineGate searchParams={searchParams} />
    </Suspense>
  );
}

async function TimelineGate({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  await requirePageUser(pagePath("/timeline", await searchParams));
  return <TimelineView />;
}
