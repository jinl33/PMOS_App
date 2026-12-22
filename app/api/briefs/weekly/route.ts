import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/session";
import {
  DEFAULT_LANGUAGE,
  WEEKLY_WINDOW_DAYS,
  WeeklyBriefRequestSchema,
  type BriefResponse,
} from "@/lib/domain/types";
import { todayInTimeZone } from "@/lib/server/clock";
import { getAppEnv } from "@/lib/server/env";
import { serveBrief } from "../../_lib/briefs";
import { jsonOk, parseJsonBody, withApiErrors } from "../../_lib/http";

/**
 * POST /api/briefs/weekly — cookie only (same-origin). Window = [dateTo − 6, dateTo];
 * dateTo defaults to today in APP_TIMEZONE, language to DEFAULT_LANGUAGE.
 * Generates or reuses a cached reflection (SPEC §5.2).
 */
export const POST = withApiErrors("briefs/weekly", async (request: NextRequest) => {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, WeeklyBriefRequestSchema);
  if (!body.ok) return body.response;

  const response = await serveBrief({
    userId: auth.userId,
    kind: "weekly_reflection",
    language: body.data.language ?? DEFAULT_LANGUAGE,
    lookbackDays: WEEKLY_WINDOW_DAYS,
    dateTo: body.data.dateTo ?? todayInTimeZone(getAppEnv().APP_TIMEZONE),
    forceRegenerate: body.data.forceRegenerate === true,
    context: "briefs/weekly",
  });
  return jsonOk<BriefResponse>(response);
});
