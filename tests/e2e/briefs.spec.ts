/**
 * §4 Briefs: no POST on load, generation on press with the UI language, cached
 * hint + Regenerate, Copy Markdown = stored contentMd, Markdown tables render,
 * raw HTML never renders, print CSS hides nav and buttons.
 */
import type { Page, Request, Response } from "@playwright/test";
import {
  addDays,
  apiJson,
  expect,
  gotoSettled,
  reseed,
  seoulToday,
  setLanguageCookie,
  strings,
  test,
} from "./fixtures";

const ko = strings.ko;
const en = strings.en;

type BriefResponse = { brief: { contentMd: string; language: string; briefType: string }; cached: boolean };

function briefPost(page: Page, kind: "weekly" | "clinic"): Promise<Response> {
  return page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === `/api/briefs/${kind}`,
  );
}

function region(page: Page, name: string) {
  return page.getByRole("main").getByRole("region", { name });
}

test.describe("Briefs", () => {
  test.beforeEach(() => reseed("transition-60"));

  test("opening /briefs never POSTs a brief (load + reload)", async ({ page }) => {
    const posts: Request[] = [];
    page.on("request", (r) => {
      if (r.method() !== "GET" && new URL(r.url()).pathname.startsWith("/api/briefs")) posts.push(r);
    });
    await gotoSettled(page, "/briefs");
    await page.waitForTimeout(1_500);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1_500);
    expect(posts.map((r) => `${r.method()} ${r.url()}`)).toEqual([]);
    await expect(page.getByRole("main").getByRole("article")).toHaveCount(0);
  });

  test("weekly, 한의원 and OB/GYN generate on button press and send the UI language / chosen language (KO UI)", async ({ page }) => {
    await gotoSettled(page, "/briefs");

    // Weekly → UI language.
    const weekly = region(page, ko.briefs.weeklyHeading);
    let resP = briefPost(page, "weekly");
    await weekly.getByRole("button", { name: ko.briefs.weeklyPrepare }).click();
    let res = await resP;
    expect(res.status()).toBe(200);
    expect(res.request().postDataJSON()).toMatchObject({ language: "ko" });
    const weeklyBody = (await res.json()) as BriefResponse;
    expect(weeklyBody.brief.language).toBe("ko");
    await expect(weekly.getByText(weeklyBody.brief.contentMd.slice(0, 20))).toBeVisible();

    // 한의원 → defaults to the UI language, lookback 30.
    const hanuiwon = region(page, ko.briefs.hanuiwonHeading);
    await expect(hanuiwon.getByRole("radiogroup", { name: ko.briefs.outputLanguageLabel }).getByRole("radio", { name: ko.common.korean })).toBeChecked();
    resP = briefPost(page, "clinic");
    await hanuiwon.getByRole("button", { name: ko.briefs.prepareHanuiwon }).click();
    res = await resP;
    expect(res.request().postDataJSON()).toMatchObject({ briefType: "hanuiwon_visit", lookbackDays: 30, language: "ko" });
    await expect(hanuiwon.getByRole("article", { name: ko.briefs.documentLabel(ko.briefs.hanuiwonHeading) })).toBeVisible();

    // OB/GYN → user picks 60 days + English output.
    const obgyn = region(page, ko.briefs.obgynHeading);
    await obgyn.getByRole("radiogroup", { name: ko.briefs.lookbackLabel }).getByRole("radio", { name: ko.briefs.lookbackOption(60) }).click();
    await obgyn.getByRole("radiogroup", { name: ko.briefs.outputLanguageLabel }).getByRole("radio", { name: ko.common.english }).click();
    resP = briefPost(page, "clinic");
    await obgyn.getByRole("button", { name: ko.briefs.prepareObgyn }).click();
    res = await resP;
    expect(res.request().postDataJSON()).toMatchObject({ briefType: "obgyn_visit", lookbackDays: 60, language: "en" });
    const obBody = (await res.json()) as BriefResponse;
    expect(obBody.brief.language).toBe("en");
    const article = obgyn.getByRole("article", { name: ko.briefs.documentLabel(ko.briefs.obgynHeading) });
    await expect(article).toBeVisible();
    await expect(article.locator("table").first()).toBeVisible();
    // The deterministic header shows the same Day count as Home.
    await expect(article).toContainText("60");
  });

  test("EN UI: weekly and clinic briefs default to English", async ({ page, context }) => {
    await setLanguageCookie(context, "en");
    await gotoSettled(page, "/briefs");
    const weekly = region(page, en.briefs.weeklyHeading);
    let resP = briefPost(page, "weekly");
    await weekly.getByRole("button", { name: en.briefs.weeklyPrepare }).click();
    let res = await resP;
    expect(res.request().postDataJSON()).toMatchObject({ language: "en" });

    const hanuiwon = region(page, en.briefs.hanuiwonHeading);
    await expect(hanuiwon.getByRole("radiogroup", { name: en.briefs.outputLanguageLabel }).getByRole("radio", { name: en.common.english })).toBeChecked();
    resP = briefPost(page, "clinic");
    await hanuiwon.getByRole("button", { name: en.briefs.prepareHanuiwon }).click();
    res = await resP;
    expect(res.request().postDataJSON()).toMatchObject({ briefType: "hanuiwon_visit", language: "en" });
    await expect(hanuiwon.getByRole("article", { name: en.briefs.documentLabel(en.briefs.hanuiwonHeading) })).toBeVisible();
  });

  test("a cached repeat shows a calm 'saved earlier' hint and Regenerate forces a fresh brief", async ({ page }) => {
    await gotoSettled(page, "/briefs");
    const hanuiwon = region(page, ko.briefs.hanuiwonHeading);
    let resP = briefPost(page, "clinic");
    await hanuiwon.getByRole("button", { name: ko.briefs.prepareHanuiwon }).click();
    expect(((await (await resP).json()) as BriefResponse).cached).toBe(false);
    await expect(hanuiwon.getByRole("button", { name: ko.briefs.regenerate })).toHaveCount(0);

    await page.reload();
    await page.waitForLoadState("networkidle");
    resP = briefPost(page, "clinic");
    await hanuiwon.getByRole("button", { name: ko.briefs.prepareHanuiwon }).click();
    expect(((await (await resP).json()) as BriefResponse).cached).toBe(true);
    const cachedPrefix = ko.briefs.cachedHint("§").split("§")[0];
    await expect(hanuiwon.getByText(cachedPrefix)).toBeVisible();
    const regenerate = hanuiwon.getByRole("button", { name: ko.briefs.regenerate });
    await expect(regenerate).toBeVisible();

    resP = briefPost(page, "clinic");
    await regenerate.click();
    const res = await resP;
    expect(res.request().postDataJSON()).toMatchObject({ forceRegenerate: true, briefType: "hanuiwon_visit" });
    expect(((await res.json()) as BriefResponse).cached).toBe(false);
    await expect(hanuiwon.getByText(cachedPrefix)).toHaveCount(0);

    // Weekly: Refresh forces a new reflection; a repeat Prepare after reload is served from cache.
    const weekly = region(page, ko.briefs.weeklyHeading);
    resP = briefPost(page, "weekly");
    await weekly.getByRole("button", { name: ko.briefs.weeklyPrepare }).click();
    expect(((await (await resP).json()) as BriefResponse).cached).toBe(false);
    resP = briefPost(page, "weekly");
    await weekly.getByRole("button", { name: ko.briefs.weeklyRefresh }).click();
    const refreshed = await resP;
    expect(refreshed.request().postDataJSON()).toMatchObject({ forceRegenerate: true, language: "ko" });
    expect(((await refreshed.json()) as BriefResponse).cached).toBe(false);

    await page.reload();
    await page.waitForLoadState("networkidle");
    resP = briefPost(page, "weekly");
    await weekly.getByRole("button", { name: ko.briefs.weeklyPrepare }).click();
    expect(((await (await resP).json()) as BriefResponse).cached).toBe(true);
    await expect(weekly.getByText(cachedPrefix)).toBeVisible();
    // Weekly's regenerate control is the SPEC "Refresh" button (sends forceRegenerate, checked above).
    await expect(weekly.getByRole("button", { name: ko.briefs.weeklyRefresh })).toBeVisible();
  });

  test("Copy Markdown puts exactly the response's contentMd on the clipboard; tables render as tables", async ({ page }) => {
    await gotoSettled(page, "/briefs");
    const hanuiwon = region(page, ko.briefs.hanuiwonHeading);
    const resP = briefPost(page, "clinic");
    await hanuiwon.getByRole("button", { name: ko.briefs.prepareHanuiwon }).click();
    const body = (await (await resP).json()) as BriefResponse;
    expect(body.brief.contentMd).toContain("|");

    const article = hanuiwon.getByRole("article", { name: ko.briefs.documentLabel(ko.briefs.hanuiwonHeading) });
    await expect(article.locator("table").first()).toBeVisible();
    expect(await article.locator("th").count()).toBeGreaterThanOrEqual(2);
    expect(await article.locator("td").count()).toBeGreaterThanOrEqual(4);
    // No raw Markdown table syntax leaks into the rendered text.
    expect(await article.innerText()).not.toMatch(/\|\s*-{3,}/);

    await page.evaluate(() => navigator.clipboard.writeText("(empty)"));
    await hanuiwon.getByRole("button", { name: ko.briefs.copy }).click();
    await expect(hanuiwon.getByText(ko.briefs.copied)).toBeVisible();
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toBe(body.brief.contentMd);
  });

  test("raw HTML in a day note never renders as elements in any brief", async ({ page }) => {
    const today = seoulToday();
    const payload = `<script>window.__pwned = 1</script><img src=x onerror="window.__pwned = 2"> 손발이 따뜻했음 <b>bold</b>`;
    for (const d of [-1, -2, -3]) {
      await apiJson(page, "PUT", `/api/logs/${addDays(today, d)}`, { rawNote: payload, energyLevel: 2 });
    }
    await gotoSettled(page, "/briefs");
    const sections = [
      [ko.briefs.weeklyHeading, ko.briefs.weeklyPrepare, "weekly"],
      [ko.briefs.hanuiwonHeading, ko.briefs.prepareHanuiwon, "clinic"],
      [ko.briefs.obgynHeading, ko.briefs.prepareObgyn, "clinic"],
    ] as const;
    for (const [heading, button, kind] of sections) {
      const sec = region(page, heading);
      const resP = briefPost(page, kind);
      await sec.getByRole("button", { name: button }).click();
      expect((await resP).status()).toBe(200);
    }
    const main = page.getByRole("main");
    await expect(main.getByRole("article")).toHaveCount(3);
    expect(await main.locator("script, img, iframe, object, embed, b").count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  });

  test("Markdown renderer: raw HTML inside contentMd stays inert while GFM tables still render", async ({ page }) => {
    await gotoSettled(page, "/briefs");
    const injected =
      "\n\n<script>window.__pwned = 3</script>\n\n<img src=x onerror=\"window.__pwned = 4\">\n\n<iframe src=\"/\"></iframe>\n\n| A | B |\n|---|---|\n| 1 | 2 |\n";
    await page.route("**/api/briefs/clinic", async (route) => {
      const real = await route.fetch();
      const body = (await real.json()) as BriefResponse;
      body.brief.contentMd += injected;
      await route.fulfill({ response: real, json: body });
    });
    const hanuiwon = region(page, ko.briefs.hanuiwonHeading);
    await hanuiwon.getByRole("button", { name: ko.briefs.prepareHanuiwon }).click();
    const article = hanuiwon.getByRole("article", { name: ko.briefs.documentLabel(ko.briefs.hanuiwonHeading) });
    await expect(article).toBeVisible();
    await expect(article.getByRole("cell", { name: "2", exact: true })).toBeVisible();
    expect(await article.locator("script, img, iframe, object, embed").count()).toBe(0);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  });

  test("print media hides the bottom nav and every button but keeps the brief", async ({ page }) => {
    await gotoSettled(page, "/briefs");
    const hanuiwon = region(page, ko.briefs.hanuiwonHeading);
    const resP = briefPost(page, "clinic");
    await hanuiwon.getByRole("button", { name: ko.briefs.prepareHanuiwon }).click();
    await resP;
    const article = hanuiwon.getByRole("article", { name: ko.briefs.documentLabel(ko.briefs.hanuiwonHeading) });
    await expect(article).toBeVisible();

    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("navigation", { name: ko.nav.label })).toBeHidden();
    const visibleButtons = await page.locator("button:visible, [role=button]:visible").evaluateAll((els) =>
      els.map((e) => (e.getAttribute("aria-label") ?? e.textContent ?? "").trim()),
    );
    expect(visibleButtons, "buttons still visible in print").toEqual([]);
    await expect(article).toBeVisible();
    await expect(article.locator("table").first()).toBeVisible();

    await page.emulateMedia({ media: "screen" });
    await expect(page.getByRole("navigation", { name: ko.nav.label })).toBeVisible();
  });
});
