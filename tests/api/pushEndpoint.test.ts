import { describe, expect, it } from "vitest";
import { checkPushEndpoint, isAllowedPushHost, parseIpv6 } from "@/app/api/_lib/pushEndpoint";

describe("checkPushEndpoint: allowed (allowlisted Web Push services only)", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc:def",
    "https://FCM.GoogleAPIs.com/fcm/send/abc",
    "https://fcm.googleapis.com./fcm/send/abc",
    "https://fcm.googleapis.com:443/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
    "https://web.push.apple.com/QGv1",
    "https://api.push.apple.com/3/device/x",
  ])("%s", (endpoint) => {
    expect(checkPushEndpoint(endpoint)).toEqual({ ok: true });
  });
});

describe("checkPushEndpoint: rejected (not an allowlisted push service)", () => {
  it.each([
    ["Windows WNS", "https://wns2-par02p.notify.windows.com/w/?token=x"],
    ["arbitrary public host", "https://push.example.com/endpoint"],
    ["bare push.apple.com", "https://push.apple.com/x"],
    ["suffix lookalike", "https://evilpush.apple.com/x"],
    ["allowlisted name as a subdomain", "https://fcm.googleapis.com.evil.example/x"],
    ["subdomain of fcm", "https://x.fcm.googleapis.com/x"],
    ["other mozilla host", "https://push.services.mozilla.com/x"],
    ["non-default port", "https://fcm.googleapis.com:8443/fcm/send/abc"],
    ["public IPv4", "https://8.8.8.8/x"],
    ["public IPv4 outside 172.16/12", "https://172.32.0.1/x"],
    ["public IPv4 outside CGNAT", "https://100.128.0.1/x"],
    ["public IPv6", "https://[2001:4860:4860::8888]/x"],
    ["IPv4-mapped public", "https://[::ffff:8.8.8.8]/x"],
  ])("%s", (_label, endpoint) => {
    const result = checkPushEndpoint(endpoint);
    expect(result.ok).toBe(false);
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/push service|default https port/) });
  });
});

describe("isAllowedPushHost", () => {
  it.each([
    ["fcm.googleapis.com", true],
    ["FCM.GOOGLEAPIS.COM", true],
    ["fcm.googleapis.com..", true],
    ["updates.push.services.mozilla.com", true],
    ["web.push.apple.com", true],
    ["a.b.push.apple.com", true],
    ["push.apple.com", false],
    ["apple.com", false],
    ["googleapis.com", false],
    ["fcm.googleapis.com.example", false],
    ["", false],
  ])("%s → %s", (host, expected) => {
    expect(isAllowedPushHost(host)).toBe(expected);
  });
});

describe("checkPushEndpoint: rejected (SSRF)", () => {
  it.each([
    // names
    ["localhost", "https://localhost/x"],
    ["LOCALHOST with trailing dot", "https://LOCALHOST./x"],
    ["*.localhost", "https://api.localhost/x"],
    ["*.local", "https://printer.local/x"],
    ["*.local with trailing dot", "https://printer.local./x"],
    ["*.internal", "https://metadata.google.internal/computeMetadata"],
    ["single-label host", "https://intranet/x"],
    // IPv4 (incl. forms the URL parser canonicalizes)
    ["loopback", "https://127.0.0.1/x"],
    ["loopback hex", "https://0x7f.1/x"],
    ["loopback integer", "https://2130706433/x"],
    ["loopback 127/8", "https://127.255.0.9/x"],
    ["0.0.0.0", "https://0.0.0.0/x"],
    ["0/8", "https://0.1.2.3/x"],
    ["10/8", "https://10.1.2.3/x"],
    ["172.16/12 low", "https://172.16.0.1/x"],
    ["172.16/12 high", "https://172.31.255.255/x"],
    ["192.168/16", "https://192.168.1.1/x"],
    ["link-local / cloud metadata", "https://169.254.169.254/latest/meta-data"],
    ["CGNAT low", "https://100.64.0.1/x"],
    ["CGNAT high", "https://100.127.255.255/x"],
    ["multicast", "https://224.0.0.1/x"],
    ["broadcast", "https://255.255.255.255/x"],
    // IPv6
    ["::1", "https://[::1]/x"],
    ["::1 long form", "https://[0:0:0:0:0:0:0:1]/x"],
    ["::", "https://[::]/x"],
    ["link-local fe80::/10", "https://[fe80::1]/x"],
    ["link-local febf", "https://[febf::1]/x"],
    ["unique-local fc00::/7", "https://[fc00::1]/x"],
    ["unique-local fd", "https://[fd12:3456::1]/x"],
    ["site-local fec0::/10", "https://[fec0::1]/x"],
    ["multicast ff02", "https://[ff02::1]/x"],
    ["IPv4-mapped loopback", "https://[::ffff:127.0.0.1]/x"],
    ["IPv4-mapped loopback hex", "https://[::ffff:7f00:1]/x"],
    ["IPv4-mapped private", "https://[::ffff:10.0.0.1]/x"],
    ["IPv4-mapped link-local", "https://[::ffff:169.254.169.254]/x"],
    ["IPv4-mapped CGNAT", "https://[::ffff:100.64.0.1]/x"],
    ["IPv4-compatible loopback", "https://[::127.0.0.1]/x"],
    ["NAT64 loopback", "https://[64:ff9b::7f00:1]/x"],
    // other
    ["credentials in URL", "https://user:pass@fcm.googleapis.com/x"],
    ["http scheme", "http://fcm.googleapis.com/x"],
    ["not a URL", "not a url"],
  ])("%s", (_label, endpoint) => {
    const result = checkPushEndpoint(endpoint);
    expect(result.ok).toBe(false);
  });

  it("private/loopback checks still run first (specific reasons, not the allowlist message)", () => {
    expect(checkPushEndpoint("https://127.0.0.1/x")).toEqual({ ok: false, reason: "endpoint host is not a public address" });
    expect(checkPushEndpoint("https://[::1]/x")).toEqual({ ok: false, reason: "endpoint host is not a public address" });
    expect(checkPushEndpoint("https://printer.local/x")).toEqual({
      ok: false,
      reason: "endpoint host is not a public host name",
    });
    expect(checkPushEndpoint("https://user:pass@fcm.googleapis.com/x")).toEqual({
      ok: false,
      reason: "endpoint must not contain credentials",
    });
  });
});

describe("parseIpv6", () => {
  it.each([
    ["::1", [0, 0, 0, 0, 0, 0, 0, 1]],
    ["::", [0, 0, 0, 0, 0, 0, 0, 0]],
    ["1:2:3:4:5:6:7:8", [1, 2, 3, 4, 5, 6, 7, 8]],
    ["::ffff:127.0.0.1", [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]],
    ["2001:db8::1", [0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]],
  ])("%s", (text, groups) => {
    expect(parseIpv6(text)).toEqual(groups);
  });

  it.each(["1::2::3", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "12345::", "::1.2.3", "::ffff:256.0.0.1", "g::1"])(
    "rejects %s",
    (text) => {
      expect(parseIpv6(text)).toBeNull();
    },
  );
});
