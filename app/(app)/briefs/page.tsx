import { Suspense } from "react";
import BriefsView from "@/components/briefs/BriefsView";
import { PageSkeleton } from "@/components/Skeleton";
import { requirePageUserAtRequest } from "@/app/_lib/pageAuth";
import { pagePath, type SearchParamsRecord } from "../../_lib/nextPath";

/** Briefs — weekly reflection + 한의원 / OB/GYN visit briefs (SPEC §7). */
export default function BriefsPage({ searchParams }: PageProps<"/briefs">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <BriefsGate searchParams={searchParams} />
    </Suspense>
  );
}

async function BriefsGate({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  await requirePageUserAtRequest(pagePath("/briefs", await searchParams));
  return <BriefsView />;
}
