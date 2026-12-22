import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/session";
import { computeAmenorrheaState } from "@/lib/domain/amenorrhea";
import { isRegimenActiveOn, pickHeaderRegimenLabel } from "@/lib/domain/regimens";
import { TodayQuerySchema, type TodayResponse } from "@/lib/domain/types";
import { todayInTimeZone } from "@/lib/server/clock";
import { getAppEnv } from "@/lib/server/env";
import { getLog, listLogsUpTo, listRegimens } from "@/lib/server/repo";
import { jsonOk, parseInput, pickQuery, withApiErrors } from "../_lib/http";

/**
 * GET /api/today?date=YYYY-MM-DD — cookie only (no bearer).
 * `date` defaults to today in APP_TIMEZONE and is the "today" of the amenorrhea math.
 */
export const GET = withApiErrors("today", async (request: NextRequest) => {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;

  const query = parseInput(pickQuery(request.nextUrl.searchParams, ["date"]), TodayQuerySchema, "query");
  if (!query.ok) return query.response;
  const date = query.data.date ?? todayInTimeZone(getAppEnv().APP_TIMEZONE);

  const [log, logs, regimens] = await Promise.all([
    getLog(auth.userId, date),
    listLogsUpTo(auth.userId, date),
    listRegimens(auth.userId),
  ]);

  return jsonOk<TodayResponse>({
    date,
    log,
    activeRegimens: regimens.filter((regimen) => isRegimenActiveOn(regimen, date)),
    amenorrheaState: computeAmenorrheaState({ today: date, logs, regimens }),
    headerRegimenLabel: pickHeaderRegimenLabel(regimens, date),
  });
});
