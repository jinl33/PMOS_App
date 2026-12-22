import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/session";
import type { ExportResponse } from "@/lib/domain/types";
import { todayInTimeZone } from "@/lib/server/clock";
import { getAppEnv } from "@/lib/server/env";
import { exportAll } from "@/lib/server/repo";
import { jsonOk, withApiErrors } from "../_lib/http";

/** GET /api/export — cookie only. Complete user data as a JSON download (no push keys). */
export const GET = withApiErrors("export", async (request: NextRequest) => {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;

  const data = await exportAll(auth.userId);
  const today = todayInTimeZone(getAppEnv().APP_TIMEZONE);
  return jsonOk<ExportResponse>(data, {
    headers: {
      "Content-Disposition": `attachment; filename="pmos-export-${today}.json"`,
      "Cache-Control": "no-store",
    },
  });
});
