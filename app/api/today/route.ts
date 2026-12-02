import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/session";
import { jsonError, withApiErrors } from "../_lib/http";

/** GET /api/today — cookie only (no bearer). Milestone 3 implements the body. */
export const GET = withApiErrors("today", async (request: NextRequest) => {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;
  return jsonError("not_implemented", "GET /api/today is not implemented yet (Milestone 3)", 501);
});
