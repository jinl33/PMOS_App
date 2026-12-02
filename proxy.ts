/**
 * First-line auth gate (Next.js 16 `proxy`, formerly middleware; Node runtime).
 *
 * Verifies the session cookie's HMAC signature; mere presence is not enough.
 * Route handlers re-check auth themselves (defense in depth).
 *
 * - Public: /login, /api/auth/login, /api/health.
 * - /api/*: valid cookie, or the Shortcut bearer on its allowlisted routes; else 401 JSON.
 * - Pages: valid cookie; else 307 → /login?next=<path+search>.
 * - /login with a valid cookie → 307 → /.
 * - Fails closed when SESSION_SECRET / APP_PASSCODE / DEFAULT_USER_ID are
 *   missing or invalid (APP_PASSCODE is part of the session key): /api/* → 500
 *   ApiError, pages → /login, and nothing passes through.
 */
import { NextResponse, type NextRequest } from "next/server";
import {
  isBearerAllowedRoute,
  SESSION_COOKIE_NAME,
  unauthorizedResponse,
  verifyBearer,
  verifySessionToken,
} from "@/lib/auth/session";
import type { ApiError } from "@/lib/domain/types";
import { getSessionEnv } from "@/lib/server/env";

const PUBLIC_API_PATHS = new Set(["/api/auth/login", "/api/health"]);
const LOGIN_PATH = "/login";

async function hasValidSession(request: NextRequest): Promise<boolean> {
  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return false;
  return (await verifySessionToken(token)) !== null;
}

function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (PUBLIC_API_PATHS.has(pathname)) return NextResponse.next();

  try {
    // Validate auth config before any decision, even for cookie-less requests.
    getSessionEnv();

    if (pathname === LOGIN_PATH) {
      return (await hasValidSession(request))
        ? NextResponse.redirect(new URL("/", request.url))
        : NextResponse.next();
    }

    if (isApiPath(pathname)) {
      if (await hasValidSession(request)) return NextResponse.next();
      if (isBearerAllowedRoute(request.method, pathname) && (await verifyBearer(request))) {
        return NextResponse.next();
      }
      return unauthorizedResponse();
    }

    if (await hasValidSession(request)) return NextResponse.next();
    const loginUrl = new URL(LOGIN_PATH, request.url);
    loginUrl.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(loginUrl);
  } catch (err) {
    // Misconfiguration (e.g., SESSION_SECRET missing): fail closed, log without values.
    console.error(`[proxy] auth check failed: ${err instanceof Error ? `${err.name}: ${err.message}` : "unknown"}`);
    if (pathname === LOGIN_PATH) return NextResponse.next();
    if (isApiPath(pathname)) {
      const body: ApiError = { error: { code: "internal_error", message: "Something went wrong. Please try again." } };
      return NextResponse.json(body, { status: 500, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.redirect(new URL(LOGIN_PATH, request.url));
  }
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|icons/|favicon\\.ico$|sw\\.js$|manifest\\.webmanifest$|robots\\.txt$).*)",
  ],
};
