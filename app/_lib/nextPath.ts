/**
 * Rebuilds `pathname + search` for requirePageUser(nextPath) from a page's
 * resolved `searchParams`, so a re-login returns to the same screen.
 * requirePageUser passes it through safeNextPath(), which rejects anything off-origin.
 */
export type SearchParamsRecord = Record<string, string | string[] | undefined>;

export function pagePath(pathname: string, searchParams: SearchParamsRecord): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    if (typeof value === "string") query.append(key, value);
    else if (Array.isArray(value)) for (const item of value) query.append(key, item);
  }
  const search = query.toString();
  return search ? `${pathname}?${search}` : pathname;
}
