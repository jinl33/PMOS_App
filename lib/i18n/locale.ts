/**
 * Locale preference plumbing shared by server and client code.
 *
 * The preference lives in a non-HttpOnly cookie so Server Components can read
 * it (no flash of the wrong language), and is mirrored into localStorage
 * (SPEC §7 wording). The cookie is authoritative.
 */
import { LANGUAGES } from "@/lib/domain/types";
import { DEFAULT_LOCALE, type Locale } from "./strings";

export const LOCALE_COOKIE = "pmos_lang";
export const LOCALE_STORAGE_KEY = "pmos_lang";
export const LOCALE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LANGUAGES as readonly string[]).includes(value);
}

/** A valid Locale from an untrusted value (cookie, storage), else the SPEC default. */
export function parseLocale(value: string | null | undefined): Locale {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}
