import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/session";
import { QuickActionRequestSchema, type QuickActionResponse } from "@/lib/domain/types";
import { todayInTimeZone } from "@/lib/server/clock";
import { getAppEnv } from "@/lib/server/env";
import { incrementHanYak } from "@/lib/server/repo";
import { jsonOk, parseJsonBody, withApiErrors } from "../../_lib/http";

/**
 * POST /api/logs/quick — Apple Shortcuts 1-tap (bearer) or cookie (same-origin).
 * increment_han_yak: today's date in APP_TIMEZONE; null → 1, capped at 3.
 */
export const POST = withApiErrors("logs/quick", async (request: NextRequest) => {
  const auth = await requireUser(request, { allowBearer: true });
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, QuickActionRequestSchema);
  if (!body.ok) return body.response;

  const logDate = todayInTimeZone(getAppEnv().APP_TIMEZONE);
  switch (body.data.action) {
    case "increment_han_yak": {
      const { log, capped } = await incrementHanYak(auth.userId, logDate);
      return jsonOk<QuickActionResponse>({ logDate, log, capped });
    }
  }
});
