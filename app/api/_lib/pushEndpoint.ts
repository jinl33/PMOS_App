/**
 * SSRF guard for Web Push endpoints (SPEC §6, AGENTS.md M4 note). Pure; no DNS.
 *
 * PushSubscribeRequestSchema already requires https. This additionally rejects:
 * - names: localhost, *.localhost, *.local, *.internal, and single-label hosts
 *   (no dot; never a public push service). Trailing dots are ignored.
 * - IPv4 literals in 0.0.0.0/8, 10/8, 100.64/10 (CGNAT), 127/8, 169.254/16,
 *   172.16/12, 192.168/16, 224/4 (multicast), 240/4 (reserved, broadcast).
 *   The WHATWG URL parser already canonicalizes 0x7f.1, 2130706433, etc.
 * - IPv6 literals in fe80::/10, fec0::/10, fc00::/7, ff00::/8, and any form
 *   that embeds a blocked IPv4: ::/96 (incl. :: and ::1), ::ffff:0:0/96
 *   (IPv4-mapped), 64:ff9b::/96 (NAT64).
 * - URLs with userinfo (user:pass@).
 * Then (owner rule, AGENTS.md "M4 working rules") only known Web Push services
 * pass: `*.push.apple.com`, `fcm.googleapis.com`, `updates.push.services.mozilla.com`,
 * on the default https port. IP literals and every other host are rejected.
 * V1 has no push sender; any future sender must refuse redirects and apply
 * isAllowedPushHost() to every URL it contacts.
 */

export type PushEndpointCheck = { ok: true } | { ok: false; reason: string };

const BLOCKED_NAME_SUFFIXES = [".localhost", ".local", ".internal"] as const;

/** Exact push-service hosts. */
const PUSH_SERVICE_HOSTS = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com"]);
/** Push-service host suffixes (subdomains only; the bare suffix host is not a push endpoint). */
const PUSH_SERVICE_SUFFIXES = [".push.apple.com"] as const;

/**
 * True when `hostname` (case-insensitive, trailing dots ignored) is an
 * allowlisted Web Push service: `*.push.apple.com`, `fcm.googleapis.com`, or
 * `updates.push.services.mozilla.com`.
 */
export function isAllowedPushHost(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.+$/, "");
  return PUSH_SERVICE_HOSTS.has(name) || PUSH_SERVICE_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/** [network, prefixLength] in 32-bit unsigned form. */
const BLOCKED_IPV4: ReadonlyArray<readonly [number, number]> = [
  [ipv4ToInt([0, 0, 0, 0]), 8],
  [ipv4ToInt([10, 0, 0, 0]), 8],
  [ipv4ToInt([100, 64, 0, 0]), 10],
  [ipv4ToInt([127, 0, 0, 0]), 8],
  [ipv4ToInt([169, 254, 0, 0]), 16],
  [ipv4ToInt([172, 16, 0, 0]), 12],
  [ipv4ToInt([192, 168, 0, 0]), 16],
  [ipv4ToInt([224, 0, 0, 0]), 4],
  [ipv4ToInt([240, 0, 0, 0]), 4],
];

function ipv4ToInt(octets: readonly number[]): number {
  return ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
}

function inPrefix(address: number, network: number, prefix: number): boolean {
  if (prefix === 0) return true;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return (address & mask) >>> 0 === (network & mask) >>> 0;
}

/** Dotted-quad → 32-bit unsigned, or null when not a strict a.b.c.d literal. */
function parseIpv4(text: string): number | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return ipv4ToInt(octets);
}

export function isBlockedIpv4(address: number): boolean {
  return BLOCKED_IPV4.some(([network, prefix]) => inPrefix(address, network, prefix));
}

/** IPv6 text (no brackets, no zone) → eight 16-bit groups, or null. Accepts a dotted IPv4 tail. */
export function parseIpv6(text: string): number[] | null {
  let body = text.toLowerCase();
  // Rewrite a dotted IPv4 tail ("::ffff:127.0.0.1") as two hex groups.
  const lastColon = body.lastIndexOf(":");
  if (lastColon >= 0 && body.slice(lastColon + 1).includes(".")) {
    const v4 = parseIpv4(body.slice(lastColon + 1));
    if (v4 === null) return null;
    body = `${body.slice(0, lastColon + 1)}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }

  const halves = body.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const groups: number[] = [];
    for (const group of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      groups.push(parseInt(group, 16));
    }
    return groups;
  };
  const head = toGroups(halves[0]);
  const rest = halves.length === 2 ? toGroups(halves[1]) : [];
  if (head === null || rest === null) return null;

  const explicit = head.length + rest.length;
  if (halves.length === 2) {
    if (explicit > 7) return null;
    return [...head, ...new Array<number>(8 - explicit).fill(0), ...rest];
  }
  return explicit === 8 ? head : null;
}

export function isBlockedIpv6(groups: readonly number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const embedded = ((g6 << 16) | g7) >>> 0;
  const first80Zero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (first80Zero && g5 === 0) return isBlockedIpv4(embedded); // ::/96 (::, ::1, ::a.b.c.d)
  if (first80Zero && g5 === 0xffff) return isBlockedIpv4(embedded); // ::ffff:a.b.c.d
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isBlockedIpv4(embedded);
  if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfec0) return true; // site-local fec0::/10 (deprecated)
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique-local fc00::/7
  if ((g0 & 0xff00) === 0xff00) return true; // multicast ff00::/8
  return false;
}

export function checkPushEndpoint(endpoint: string): PushEndpointCheck {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return { ok: false, reason: "endpoint must be a valid URL" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "endpoint must use https" };
  if (url.username !== "" || url.password !== "") return { ok: false, reason: "endpoint must not contain credentials" };

  const hostname = url.hostname.toLowerCase();
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    const groups = parseIpv6(hostname.slice(1, -1));
    if (groups === null || isBlockedIpv6(groups)) return { ok: false, reason: "endpoint host is not a public address" };
    return { ok: false, reason: "endpoint host is not a supported push service" };
  }

  const name = hostname.replace(/\.+$/, "");
  const v4 = parseIpv4(name);
  if (v4 !== null) {
    return isBlockedIpv4(v4)
      ? { ok: false, reason: "endpoint host is not a public address" }
      : { ok: false, reason: "endpoint host is not a supported push service" };
  }
  if (
    name === "" ||
    name === "localhost" ||
    BLOCKED_NAME_SUFFIXES.some((suffix) => name.endsWith(suffix)) ||
    !name.includes(".")
  ) {
    return { ok: false, reason: "endpoint host is not a public host name" };
  }
  if (!isAllowedPushHost(name)) return { ok: false, reason: "endpoint host is not a supported push service" };
  if (url.port !== "") return { ok: false, reason: "endpoint must use the default https port" };
  return { ok: true };
}
