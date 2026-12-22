/**
 * §10 Errors and API boundaries: calm KO/EN 404 page with a >= 48px link back to
 * Today, JSON 404 for unknown /api/* paths, 403 for cookie mutations from a
 * foreign Origin/Referer, 401 for the Shortcut bearer on non-allowlisted routes.
 */
import type { APIRequestContext, APIResponse } from "@playwright/test";
import {
  BEARER,
  addDays,
  bareRequest,
  expect,
  getRegimens,
  getToday,
  gotoSettled,
  mainHeading,
  reseed,
  seoulToday,
  setLanguageCookie,
  strings,
  test,
} from "./fixtures";
import { BASE_URL } from "./env";

const en = strings.en;

async function expectApiError(res: APIResponse, status: number, code?: string) {
  expect(res.status(), `${res.url()} -> ${res.status()}`).toBe(status);
  expect(res.headers()["content-type"]).toMatch(/application\/json/);
  const body = (await res.json()) as { error?: { code?: unknown; message?: unknown } };
  expect(typeof body.error?.code).toBe("string");
  expect(typeof body.error?.message).toBe("string");
  if (code) expect(body.error!.code).toBe(code);
  const text = JSON.stringify(body);
  expect(text).not.toMatch(/\bat \S+:\d+|stack|SELECT |INSERT |postgres/i);
}

test.describe("unknown pages", () => {
  for (const locale of ["ko", "en"] as const) {
    test(`unknown page shows a calm ${locale.toUpperCase()} 404 with a >= 48px link back to Today`, async ({ page, context }) => {
      const t = strings[locale];
      if (locale === "en") await setLanguageCookie(context, "en");
      const res = await gotoSettled(page, "/no-such-page/at-all");
      expect(res?.status()).toBe(404);
      await expect(page.getByRole("heading", { level: 1, name: t.notFound.title })).toBeVisible();
      await expect(page.getByText(t.notFound.body)).toBeVisible();
      const back = page.getByRole("link", { name: t.notFound.backToday });
      await expect(back).toBeVisible();
      const box = (await back.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(47.5);
      expect(box.height).toBeGreaterThanOrEqual(47.5);
      await back.click();
      await page.waitForURL((u) => u.pathname === "/");
      await expect(mainHeading(page)).toBeVisible();
      await expect(page.getByRole("region", { name: t.checkIn.energyLabel })).toBeVisible();
    });
  }

  test("EN 404 page: html[lang] is 'en' after hydration (matches the rendered copy)", async ({ page, context }) => {
    await setLanguageCookie(context, "en");
    await gotoSettled(page, "/no-such-page/at-all");
    await expect(page.getByRole("heading", { level: 1, name: en.notFound.title })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });
});

test.describe("API errors", () => {
  test("unknown /api/* paths return JSON 404 { error: { code, message } } (authenticated, any method)", async ({ page }) => {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"] as const) {
      const res = await page.request.fetch("/api/definitely-not-a-route/x", {
        method,
        headers: { Origin: BASE_URL },
        data: method === "GET" ? undefined : {},
      });
      await expectApiError(res, 404);
    }
    // Unauthenticated: still a JSON ApiError (401 from auth or 404), never HTML.
    const rq = await bareRequest();
    try {
      const res = await rq.get("/api/definitely-not-a-route", { maxRedirects: 0 });
      expect([401, 404]).toContain(res.status());
      await expectApiError(res, res.status());
    } finally {
      await rq.dispose();
    }
  });

  test("cookie-authenticated mutations from a foreign Origin (or Referer, or neither) get 403 and change nothing", async ({ page }) => {
    reseed("transition-60");
    const today = seoulToday();
    const regimen = (await getRegimens(page)).find((r) => r.endedAt === null)!;
    const before = await getToday(page, today);
    const req = page.request;
    const cases: Array<[string, string, unknown]> = [
      ["PUT", `/api/logs/${today}`, { energyLevel: 1 }],
      ["POST", "/api/logs/quick", { action: "increment_han_yak" }],
      ["POST", "/api/parse-note", { logDate: today, rawNote: "피곤함" }],
      ["POST", "/api/regimens", { type: "supplement", label: "CSRF test", startedAt: today }],
      ["PATCH", `/api/regimens/${regimen.id}`, { endedAt: today }],
      ["POST", "/api/briefs/weekly", { language: "ko" }],
      ["POST", "/api/briefs/clinic", { briefType: "obgyn_visit", lookbackDays: 30, language: "ko" }],
      ["POST", "/api/push/subscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "x", auth: "y" }, reminderHour: 21 }],
    ];
    const headerVariants: Array<[string, Record<string, string>]> = [
      ["foreign Origin", { Origin: "https://evil.example" }],
      ["foreign Referer, no Origin", { Referer: "https://evil.example/page" }],
      ["no Origin, no Referer", {}],
      ["null Origin", { Origin: "null" }],
    ];
    for (const [label, headers] of headerVariants) {
      for (const [method, path, data] of cases) {
        const res = await req.fetch(path, { method, data, headers });
        await expectApiError(res, 403, "forbidden");
        expect(res.status(), `${label}: ${method} ${path}`).toBe(403);
      }
    }
    const after = await getToday(page, today);
    expect(after.log).toEqual(before.log);
    const regimensAfter = await getRegimens(page);
    expect(regimensAfter.find((r) => r.label === "CSRF test")).toBeUndefined();
    expect(regimensAfter.find((r) => r.id === regimen.id)!.endedAt).toBeNull();

    // Same-origin Referer without Origin is accepted.
    const ok = await req.fetch(`/api/logs/${today}`, { method: "PUT", data: { energyLevel: 2 }, headers: { Referer: `${BASE_URL}/` } });
    expect(ok.status()).toBe(200);
  });

  test("the Shortcut bearer token is rejected (401) outside its 3 allowlisted routes and accepted on them", async () => {
    reseed("transition-60");
    const today = seoulToday();
    const rq: APIRequestContext = await bareRequest();
    try {
      const denied: Array<[string, string, unknown]> = [
        ["POST", "/api/briefs/weekly", { language: "ko" }],
        ["POST", "/api/briefs/clinic", { briefType: "hanuiwon_visit", lookbackDays: 30, language: "ko" }],
        ["GET", `/api/today?date=${today}`, undefined],
        ["GET", `/api/logs?from=${addDays(today, -7)}&to=${today}`, undefined],
        ["GET", "/api/regimens", undefined],
        ["POST", "/api/regimens", { type: "supplement", label: "Bearer test", startedAt: today }],
        ["GET", "/api/export", undefined],
        ["POST", "/api/push/subscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "x", auth: "y" }, reminderHour: 21 }],
      ];
      for (const [method, path, data] of denied) {
        const res = await rq.fetch(path, { method, data, headers: BEARER, maxRedirects: 0 });
        await expectApiError(res, 401);
      }
      // Allowlisted routes accept it (JSON body), wrong token does not.
      const put = await rq.fetch(`/api/logs/${today}`, { method: "PUT", data: { energyLevel: 2 }, headers: BEARER });
      expect(put.status()).toBe(200);
      const quick = await rq.fetch("/api/logs/quick", { method: "POST", data: { action: "increment_han_yak" }, headers: BEARER });
      expect(quick.status()).toBe(200);
      const note = await rq.fetch("/api/parse-note", { method: "POST", data: { logDate: today, rawNote: "컨디션 좋음" }, headers: BEARER });
      expect(note.status()).toBe(200);
      const wrong = await rq.fetch(`/api/logs/${today}`, {
        method: "PUT",
        data: { energyLevel: 1 },
        headers: { Authorization: `${BEARER.Authorization}x` },
      });
      await expectApiError(wrong, 401);
      const form = await rq.fetch("/api/logs/quick", { method: "POST", form: { action: "increment_han_yak" }, headers: BEARER });
      expect(form.status()).toBe(415);
    } finally {
      await rq.dispose();
    }
  });
});
