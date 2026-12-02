import type { NextRequest } from "next/server";
import { constantTimeEqual, createSessionToken, SESSION_COOKIE_NAME, sessionCookieOptions } from "@/lib/auth/session";
import { LoginRequestSchema, type OkResponse } from "@/lib/domain/types";
import { getLoginEnv, getSessionEnv } from "@/lib/server/env";
import { jsonError, jsonOk, parseJsonBody, withApiErrors } from "../../_lib/http";

/** Fixed delay on a wrong passcode (brute-force mitigation; no DB lockout in V1). */
const FAILED_LOGIN_DELAY_MS = 400;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** POST /api/auth/login — public. Sets the signed session cookie on success. */
export const POST = withApiErrors("auth/login", async (request: NextRequest) => {
  const body = await parseJsonBody(request, LoginRequestSchema);
  if (!body.ok) return body.response;

  // Missing APP_PASSCODE / SESSION_SECRET throws EnvError → generic 500 (details logged only).
  const { APP_PASSCODE } = getLoginEnv();
  const { DEFAULT_USER_ID } = getSessionEnv();

  if (!(await constantTimeEqual(body.data.passcode, APP_PASSCODE))) {
    await sleep(FAILED_LOGIN_DELAY_MS);
    return jsonError("unauthorized", "Incorrect passcode", 401);
  }

  const response = jsonOk<OkResponse>({ ok: true });
  response.cookies.set(SESSION_COOKIE_NAME, await createSessionToken(DEFAULT_USER_ID), sessionCookieOptions());
  return response;
});
