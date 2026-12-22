/**
 * Session gate for Server Components (pages and layouts that read the DB).
 * AGENTS.md: such pages re-check the session themselves; never rely on proxy.ts alone.
 *
 * Cookie only (the Shortcut bearer never authenticates a page), verified with
 * the same HMAC check as requireUser(). Server-only: reads next/headers.
 */
import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { safeNextPath } from "./redirect";
import { sessionCookieName, verifySessionToken } from "./session";

/** Any fixed origin works: safeNextPath only needs one to reject off-origin targets. */
const NEXT_PATH_BASE_ORIGIN = "http://pmos.invalid";

/**
 * The signed-in userId. Without a valid session cookie it redirects (throws
 * NEXT_REDIRECT) to `/login?next=<safeNextPath(nextPath)>`, so callers can use
 * the result directly. `nextPath` is the page to come back to after login
 * (pathname + search); a missing or unsafe value becomes "/".
 */
export async function requirePageUser(nextPath?: string): Promise<string> {
  const token = (await cookies()).get(sessionCookieName())?.value;
  const session = token ? await verifySessionToken(token) : null;
  if (!session) {
    redirect(`/login?next=${encodeURIComponent(safeNextPath(nextPath, NEXT_PATH_BASE_ORIGIN))}`);
  }
  return session.userId;
}
