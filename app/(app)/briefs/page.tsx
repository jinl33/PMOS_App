import { Suspense } from "react";
import Placeholder from "@/components/Placeholder";
import { PageSkeleton } from "@/components/Skeleton";
import { requirePageUser } from "@/lib/auth/page";
import { pagePath, type SearchParamsRecord } from "../../_lib/nextPath";

/** Briefs — weekly reflection + clinic briefs (built in M4 screen 4). */
export default function BriefsPage({ searchParams }: PageProps<"/briefs">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <BriefsGate searchParams={searchParams} />
    </Suspense>
  );
}

async function BriefsGate({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  await requirePageUser(pagePath("/briefs", await searchParams));
  return <Placeholder section="briefs" />;
}
