import { Suspense } from "react";
import Placeholder from "@/components/Placeholder";
import { PageSkeleton } from "@/components/Skeleton";
import { requirePageUser } from "@/lib/auth/page";
import { pagePath, type SearchParamsRecord } from "../_lib/nextPath";

/** Today — 10-second check-in (built in M4 screen 2). */
export default function TodayPage({ searchParams }: PageProps<"/">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <TodayGate searchParams={searchParams} />
    </Suspense>
  );
}

async function TodayGate({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  await requirePageUser(pagePath("/", await searchParams));
  return <Placeholder section="home" />;
}
