/**
 * §5 Settings: KR/EN toggle across screens + persistence, JSON export, regimen
 * edit + close via end date (no delete), push card hidden without a VAPID key.
 */
import fs from "node:fs";
import type { Page } from "@playwright/test";
import {
  addDays,
  expect,
  getRegimens,
  gotoSettled,
  mainHeading,
  reseed,
  seoulToday,
  strings,
  test,
  type Locale,
} from "./fixtures";

const ko = strings.ko;
const en = strings.en;

async function expectNavIn(page: Page, locale: Locale) {
  const t = strings[locale].nav;
  const nav = page.getByRole("navigation", { name: t.label });
  await expect(nav).toBeVisible();
  for (const name of [t.today, t.timeline, t.briefs, t.settings]) {
    await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
  }
}

test.describe("Settings", () => {
  test.beforeEach(() => reseed("transition-60"));

  test("KR/EN toggle switches labels instantly on every screen and persists across reloads", async ({ page, context }) => {
    await gotoSettled(page, "/settings");
    await expect(mainHeading(page)).toHaveText(ko.settings.title);
    const langRegion = page.getByRole("region", { name: ko.settings.languageHeading });
    await langRegion.getByRole("radio", { name: ko.common.english }).click();

    // Instant switch (no manual reload).
    await expect(mainHeading(page)).toHaveText(en.settings.title);
    await expectNavIn(page, "en");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    const cookies = await context.cookies();
    expect(cookies.find((c) => c.name === "pmos_lang")?.value).toBe("en");
    const stored = await page.evaluate(() => Object.keys(localStorage).map((k) => localStorage.getItem(k)));
    expect(stored, "language mirrored to localStorage").toContain("en");

    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(mainHeading(page)).toHaveText(en.settings.title);
    await expect(page.getByRole("region", { name: en.settings.languageHeading }).getByRole("radio", { name: en.common.english })).toBeChecked();

    const screens: Array<[string, (p: Page) => Promise<void>]> = [
      ["/", async (p) => {
        await expect(p.getByRole("region", { name: en.checkIn.energyLabel })).toBeVisible();
        await expect(p.getByRole("button", { name: en.note.submit })).toBeVisible();
      }],
      ["/timeline", async (p) => {
        await expect(mainHeading(p)).toHaveText(en.timeline.title);
        await expect(p.getByRole("button", { name: en.timeline.addSwitch })).toBeVisible();
      }],
      ["/briefs", async (p) => {
        await expect(mainHeading(p)).toHaveText(en.briefs.title);
        await expect(p.getByRole("button", { name: en.briefs.prepareObgyn })).toBeVisible();
      }],
    ];
    for (const [url, check] of screens) {
      await gotoSettled(page, url);
      await check(page);
      await expectNavIn(page, "en");
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
    }

    // And back to Korean.
    await gotoSettled(page, "/settings");
    await page.getByRole("region", { name: en.settings.languageHeading }).getByRole("radio", { name: en.common.korean }).click();
    await expect(mainHeading(page)).toHaveText(ko.settings.title);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(mainHeading(page)).toHaveText(ko.settings.title);
    await expectNavIn(page, "ko");
    await expect(page.locator("html")).toHaveAttribute("lang", "ko");
  });

  test("JSON export downloads a valid JSON file with the user's data", async ({ page }) => {
    await gotoSettled(page, "/settings");
    const regimens = await getRegimens(page);
    const region = page.getByRole("region", { name: ko.settings.exportHeading });
    const downloadP = page.waitForEvent("download");
    await region.getByRole("button", { name: ko.settings.exportButton }).click();
    const download = await downloadP;
    expect(download.suggestedFilename()).toMatch(/\.json$/);
    const file = await download.path();
    const data = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    expect(Array.isArray(data.regimens)).toBe(true);
    expect((data.regimens as unknown[]).length).toBe(regimens.length);
    const arrays = Object.values(data).filter(Array.isArray) as unknown[][];
    const hasLogs = arrays.some((a) => a.some((x) => typeof x === "object" && x !== null && "logDate" in x));
    expect(hasLogs, "export contains daily logs").toBe(true);
    await expect(region.getByText(ko.settings.exportDone)).toBeVisible();
  });

  test("a regimen can be edited and closed with an end date; there is no delete control", async ({ page }) => {
    const today = seoulToday();
    const yesterday = addDays(today, -1);
    await gotoSettled(page, "/settings");
    const before = await getRegimens(page);
    const inositol = before.find((r) => r.label === "Inositol")!;
    expect(inositol.endedAt).toBeNull();

    const list = page.getByRole("region", { name: ko.settings.regimensHeading });
    const deleteLike = /삭제|지우기|제거|delete|remove|trash/i;
    await expect(list.getByRole("button", { name: deleteLike })).toHaveCount(0);
    await expect(list.getByRole("link", { name: deleteLike })).toHaveCount(0);

    await list.getByRole("button", { name: ko.settings.editLabel("Inositol") }).click();
    const dialog = page.getByRole("dialog", { name: ko.regimenEdit.title });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: deleteLike })).toHaveCount(0);

    await dialog.getByRole("textbox", { name: ko.regimenEdit.nameLabel }).fill("Inositol (myo)");
    const ongoing = dialog.getByRole("switch", { name: ko.regimenEdit.ongoingLabel });
    await expect(ongoing).toBeChecked();
    await ongoing.click();
    await expect(ongoing).not.toBeChecked();
    const end = dialog.getByLabel(ko.regimenEdit.endLabel, { exact: true });
    await expect(end).toBeVisible();
    await end.fill(yesterday);

    const patched = page.waitForResponse((r) => r.request().method() === "PATCH" && new URL(r.url()).pathname === `/api/regimens/${inositol.id}`);
    await dialog.getByRole("button", { name: ko.regimenSheet.save }).click();
    expect((await patched).status()).toBe(200);
    await expect(dialog).toHaveCount(0);

    const after = await getRegimens(page);
    expect(after).toHaveLength(before.length);
    expect(after.find((r) => r.id === inositol.id)).toMatchObject({ label: "Inositol (myo)", endedAt: yesterday, startedAt: inositol.startedAt });

    await page.reload();
    await page.waitForLoadState("networkidle");
    const item = page.getByRole("region", { name: ko.settings.regimensHeading }).getByRole("listitem").filter({ hasText: "Inositol (myo)" });
    await expect(item).toBeVisible();
    const [, m, d] = yesterday.split("-").map(Number);
    await expect(item).toContainText(`${m}월 ${d}일`);
    await expect(item).not.toContainText("진행 중");
  });

  test("the push reminder card is hidden or disabled when no VAPID key is configured (KO + EN)", async ({ page, context }) => {
    for (const locale of ["ko", "en"] as const) {
      if (locale === "en") await context.addCookies([{ name: "pmos_lang", value: "en", url: "http://localhost:3001" }]);
      await gotoSettled(page, "/settings");
      const t = strings[locale].settings;
      const heading = page.getByRole("heading", { name: t.pushHeading });
      const enable = page.getByRole("button", { name: t.pushEnable });
      if ((await heading.count()) > 0 && (await enable.count()) > 0) {
        await expect(enable).toBeDisabled();
      } else {
        await expect(enable).toHaveCount(0);
      }
    }
  });
});
