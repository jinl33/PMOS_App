/**
 * Open-redirect guard for the post-login `next` parameter.
 *
 * Client-safe on purpose: no env access, no Node or Next.js imports. Used by
 * the /login form (Client Component) and anywhere else a redirect target comes
 * from user input. AGENTS.md: post-login redirects use this helper only.
 */

const FALLBACK = "/";

/** True when `text` contains a backslash or any C0 control char / DEL. */
function hasForbiddenChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || code === 0x5c /* \ */) return true;
  }
  return false;
}

/**
 * A same-origin `pathname + search + hash` for `raw`, or "/" when `raw` is
 * missing, malformed, or could leave `origin`.
 *
 * Rejects: empty input; backslashes and control characters (raw or
 * percent-decoded); anything not starting with exactly one "/" (so "//host",
 * "https://host", "javascript:..." fail); encoded "//" prefixes; and anything
 * that resolves to another origin. The result never starts with "//" or "/\".
 */
export function safeNextPath(raw: string | null | undefined, origin: string): string {
  if (typeof raw !== "string" || raw.length === 0) return FALLBACK;

  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return FALLBACK;
  }
  if (hasForbiddenChars(raw) || hasForbiddenChars(decoded)) return FALLBACK;
  if (!raw.startsWith("/") || raw.startsWith("//")) return FALLBACK;
  if (decoded.startsWith("//")) return FALLBACK;

  let expectedOrigin: string;
  let url: URL;
  try {
    expectedOrigin = new URL(origin).origin;
    url = new URL(raw, expectedOrigin);
  } catch {
    return FALLBACK;
  }
  if (url.origin !== expectedOrigin) return FALLBACK;

  const result = `${url.pathname}${url.search}${url.hash}`;
  if (!result.startsWith("/") || result.startsWith("//") || result.startsWith("/\\")) return FALLBACK;
  return result;
}
