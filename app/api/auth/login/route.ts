import type { NextRequest } from "next/server";
import { constantTimeEqual, createSessionToken, SESSION_COOKIE_NAME, sessionCookieOptions } from "@/lib/auth/session";
import { LoginRequestSchema, type OkResponse } from "@/lib/domain/types";
import { getSessionEnv } from "@/lib/server/env";
import { jsonError, jsonOk, parseJsonBody, withApiErrors } from "../../_lib/http";

/** Fixed delay on a wrong passcode (brute-force mitigation; no DB lockout in V1). */
const FAILED_LOGIN_DELAY_MS = 400;
const RECOMMENDED_PASSCODE_LENGTH = 8;

/** Waits at least `ms` (setTimeout alone may fire a millisecond early). */
async function sleepAtLeast(ms: number): Promise<void> {
  const deadline = performance.now() + ms;
  for (let remaining = ms; remaining > 0; remaining = deadline - performance.now()) {
    await new Promise((resolve) => setTimeout(resolve, Math.ceil(remaining)));
  }
}

let warnedShortPasscode = false;

function warnIfShortPasscodeInProduction(passcode: string): void {
  if (warnedShortPasscode || process.env.NODE_ENV !== "production") return;
  if (passcode.length < RECOMMENDED_PASSCODE_LENGTH) {
    warnedShortPasscode = true;
    console.warn(
      `[auth/login] APP_PASSCODE is shorter than ${RECOMMENDED_PASSCODE_LENGTH} characters. ` +
        `A longer passphrase is recommended: sessions last 30 days and there is no lockout.`,
    );
  }
}

/** POST /api/auth/login — public. Sets the signed session cookie on success. */
export const POST = withApiErrors("auth/login", async (request: NextRequest) => {
  const body = await parseJsonBody(request, LoginRequestSchema);
  if (!body.ok) return body.response;

  // Throws EnvError → generic 500 (logged server-side, naming the variable, never the value) when
  // APP_PASSCODE is missing or still the published .env.example placeholder, or SESSION_SECRET /
  // DEFAULT_USER_ID are invalid. The placeholder can therefore never log anyone in.
  const { APP_PASSCODE, DEFAULT_USER_ID } = getSessionEnv();
  warnIfShortPasscodeInProduction(APP_PASSCODE);

  if (!(await constantTimeEqual(body.data.passcode, APP_PASSCODE))) {
    await sleepAtLeast(FAILED_LOGIN_DELAY_MS);
    return jsonError("unauthorized", "Incorrect passcode", 401);
  }

  const response = jsonOk<OkResponse>({ ok: true });
  response.cookies.set(SESSION_COOKIE_NAME, await createSessionToken(DEFAULT_USER_ID), sessionCookieOptions());
  return response;
});
