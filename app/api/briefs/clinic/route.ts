import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/session";
import { ClinicBriefRequestSchema, type BriefResponse } from "@/lib/domain/types";
import { todayInTimeZone } from "@/lib/server/clock";
import { getAppEnv } from "@/lib/server/env";
import { serveBrief } from "../../_lib/briefs";
import { jsonOk, parseJsonBody, withApiErrors } from "../../_lib/http";

/**
 * POST /api/briefs/clinic — cookie only (same-origin).
 * Window = [dateTo − (lookbackDays − 1), dateTo]; dateTo defaults to today in APP_TIMEZONE.
 * contentMd = deterministic Markdown header from WindowStats + narrative (SPEC §5.3).
 */
export const POST = withApiErrors("briefs/clinic", async (request: NextRequest) => {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, ClinicBriefRequestSchema);
  if (!body.ok) return body.response;

  const response = await serveBrief({
    userId: auth.userId,
    kind: body.data.briefType,
    language: body.data.language,
    lookbackDays: body.data.lookbackDays,
    dateTo: body.data.dateTo ?? todayInTimeZone(getAppEnv().APP_TIMEZONE),
    forceRegenerate: body.data.forceRegenerate === true,
    context: "briefs/clinic",
  });
  return jsonOk<BriefResponse>(response);
});
