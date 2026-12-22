import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/session";
import { diffDays } from "@/lib/domain/dates";
import { LogsRangeQuerySchema, MAX_RANGE_DAYS, type LogsRangeResponse } from "@/lib/domain/types";
import { listLogsInRange } from "@/lib/server/repo";
import { jsonError, jsonOk, parseInput, pickQuery, withApiErrors } from "../_lib/http";

/**
 * GET /api/logs?from=YYYY-MM-DD&to=YYYY-MM-DD — cookie only.
 * Inclusive range; from <= to; at most MAX_RANGE_DAYS calendar days (inclusive count).
 */
export const GET = withApiErrors("logs", async (request: NextRequest) => {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;

  const query = parseInput(pickQuery(request.nextUrl.searchParams, ["from", "to"]), LogsRangeQuerySchema, "query");
  if (!query.ok) return query.response;
  const { from, to } = query.data;
  if (from > to) return jsonError("validation_error", "Invalid query: from must be on or before to", 400);
  if (diffDays(to, from) + 1 > MAX_RANGE_DAYS) {
    return jsonError("validation_error", `Invalid query: the range may span at most ${MAX_RANGE_DAYS} days`, 400);
  }

  const logs = await listLogsInRange(auth.userId, from, to);
  return jsonOk<LogsRangeResponse>({ from, to, logs });
});
