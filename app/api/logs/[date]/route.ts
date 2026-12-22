import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/session";
import { DailyLogPatchSchema, LogDateParamSchema, type DailyLogResponse } from "@/lib/domain/types";
import { upsertLogPatch } from "@/lib/server/repo";
import { jsonOk, parseInput, parseJsonBody, withApiErrors } from "../../_lib/http";

type Context = { params: Promise<{ date: string }> };

/**
 * PUT /api/logs/:date — cookie (same-origin) or Shortcut bearer.
 * Absent field = unchanged, present = absolute set (null clears); bodySignals
 * merges per key; supplementsTaken replaces. Creates the row when missing.
 */
export const PUT = withApiErrors("logs/[date]", async (request: NextRequest, context: Context) => {
  const auth = await requireUser(request, { allowBearer: true });
  if (!auth.ok) return auth.response;

  const params = parseInput(await context.params, LogDateParamSchema, "path");
  if (!params.ok) return params.response;
  const body = await parseJsonBody(request, DailyLogPatchSchema);
  if (!body.ok) return body.response;

  const log = await upsertLogPatch(auth.userId, params.data.date, body.data);
  return jsonOk<DailyLogResponse>({ log });
});
