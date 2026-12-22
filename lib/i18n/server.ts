/**
 * Server-side locale read. Reads `cookies()`, so callers must sit inside a
 * <Suspense> boundary (cacheComponents).
 */
import "server-only";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, parseLocale } from "./locale";
import type { Locale } from "./strings";

export async function getLocale(): Promise<Locale> {
  return parseLocale((await cookies()).get(LOCALE_COOKIE)?.value);
}
