import { Suspense } from "react";
import Placeholder from "@/components/Placeholder";
import { PageSkeleton } from "@/components/Skeleton";
import { requirePageUser } from "@/lib/auth/page";
import { pagePath, type SearchParamsRecord } from "../../_lib/nextPath";

/** Timeline — multi-layer view (built in M4 screen 3). */
export default function TimelinePage({ searchParams }: PageProps<"/timeline">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <TimelineGate searchParams={searchParams} />
    </Suspense>
  );
}

async function TimelineGate({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  await requirePageUser(pagePath("/timeline", await searchParams));
  return <Placeholder section="timeline" />;
}
