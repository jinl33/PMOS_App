/**
 * Session gate for authenticated pages and layouts, run at request time.
 *
 * verifySessionToken compares the token's expiry with Date.now(). With
 * cacheComponents + partialPrefetching, Next also renders these subtrees in a
 * prerender pass where cookies() resolves but the current time is rejected
 * ("blocking-prerender-current-time"). connection() defers the check to the
 * request render, which is where it belongs anyway.
 */
import "server-only";
import { connection } from "next/server";
import { requirePageUser } from "@/lib/auth/page";

export async function requirePageUserAtRequest(nextPath?: string): Promise<string> {
  await connection();
  return requirePageUser(nextPath);
}
