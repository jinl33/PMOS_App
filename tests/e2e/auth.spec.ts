/**
 * §1 Auth: redirects keep the exact path, calm wrong-passcode error, login lands
 * on the requested page, production session cookie attributes, same-origin `next`.
 */
import { NO_SESSION, expect, findRedColors, loginViaUi, mainHeading, strings, test } from "./fixtures";
import { E2E_PASSCODE } from "./env";

const ko = strings.ko;

test.describe("auth (no session)", () => {
  test.use({ storageState: NO_SESSION });

  test("unauthenticated / and /timeline?x=1 redirect to /login?next=<exact path>", async ({ page }) => {
    await page.goto("/");
    let url = new URL(page.url());
    expect(url.pathname).toBe("/login");
    expect(url.searchParams.get("next")).toBe("/");

    await page.goto("/timeline?x=1");
    url = new URL(page.url());
    expect(url.pathname).toBe("/login");
    expect(url.searchParams.get("next")).toBe("/timeline?x=1");
  });

  test("wrong passcode shows a calm, non-red error and stays on /login", async ({ page }) => {
    await page.goto("/login?next=%2F");
    await page.waitForLoadState("networkidle");
    await loginViaUi(page, "definitely-not-the-passcode");
    const alert = page.getByRole("alert").filter({ hasText: ko.login.invalid });
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText(ko.login.invalid);
    expect(new URL(page.url()).pathname).toBe("/login");
    expect(await findRedColors(page), "no red-dominant colours on the login error state").toEqual([]);
    const cookies = await page.context().cookies();
    expect(cookies.find((c) => c.name.includes("pmos_session"))).toBeUndefined();
  });

  test("login lands on the requested page and sets a __Host- production cookie that survives on http://localhost:3001", async ({ page }) => {
    await page.goto("/timeline?x=1");
    await page.waitForLoadState("networkidle");
    const loginResponse = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/login");
    await loginViaUi(page, E2E_PASSCODE);
    const res = await loginResponse;
    expect(res.status()).toBe(200);

    await page.waitForURL((u) => u.pathname === "/timeline");
    expect(new URL(page.url()).search).toBe("?x=1");
    await expect(mainHeading(page)).toHaveText(ko.timeline.title);

    // Set-Cookie attributes as sent by the server.
    const setCookie = (await res.headerValue("set-cookie")) ?? "";
    expect(setCookie).toMatch(/^__Host-pmos_session=/);
    expect(setCookie).toMatch(/;\s*HttpOnly/i);
    expect(setCookie).toMatch(/;\s*Secure/i);
    expect(setCookie).toMatch(/;\s*Path=\/(;|$)/i);
    expect(setCookie).not.toMatch(/;\s*Domain=/i);

    // Browser-side view: the cookie is stored (host-only) on http://localhost.
    const cookies = await page.context().cookies();
    const session = cookies.find((c) => c.name === "__Host-pmos_session");
    expect(session, "session cookie stored by the browser").toBeTruthy();
    expect(session!.httpOnly).toBe(true);
    expect(session!.secure).toBe(true);
    expect(session!.path).toBe("/");
    expect(session!.domain).toBe("localhost");
    expect(cookies.some((c) => c.name === "pmos_session")).toBe(false);
    // Not readable from page JS (HttpOnly).
    expect(await page.evaluate(() => document.cookie)).not.toContain("pmos_session");

    // Survives a reload and navigation on http://localhost:3001.
    await page.reload();
    await expect(mainHeading(page)).toHaveText(ko.timeline.title);
    await page.goto("/settings");
    expect(new URL(page.url()).pathname).toBe("/settings");
    await expect(mainHeading(page)).toHaveText(ko.settings.title);
  });

  for (const evil of ["https://evil.example/", "//evil.example/x", "/\\evil.example"]) {
    test(`post-login redirect ignores a cross-origin next=${evil}`, async ({ page }) => {
      await page.goto(`/login?next=${encodeURIComponent(evil)}`);
      await page.waitForLoadState("networkidle");
      await loginViaUi(page, E2E_PASSCODE);
      await page.waitForURL((u) => u.origin === "http://localhost:3001" && u.pathname !== "/login");
      expect(new URL(page.url()).origin).toBe("http://localhost:3001");
    });
  }
});
