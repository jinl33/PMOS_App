import type { NextRequest } from "next/server";
import { requireUser, sessionCookieName, sessionCookieOptions } from "@/lib/auth/session";
import type { OkResponse } from "@/lib/domain/types";
import { jsonOk, withApiErrors } from "../../_lib/http";

/** POST /api/auth/logout — cookie session only. Clears the session cookie. */
export const POST = withApiErrors("auth/logout", async (request: NextRequest) => {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;

  const response = jsonOk<OkResponse>({ ok: true });
  response.cookies.set(sessionCookieName(), "", { ...sessionCookieOptions(), maxAge: 0, expires: new Date(0) });
  return response;
});
