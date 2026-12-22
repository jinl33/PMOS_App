/**
 * §3 Timeline: 14D/30D/90D switching, the one-slider day grid (pointer + keyboard),
 * day drawer edits persist, and the + Add / Switch Regimen sheet.
 */
import type { Page } from "@playwright/test";
import {
  addDays,
  expect,
  getRegimens,
  getToday,
  gotoSettled,
  reseed,
  seoulToday,
  strings,
  test,
  waitForLogPut,
} from "./fixtures";

const ko = strings.ko;

/** "12월 20일" for 2026-12-20 (the KO date label the grid and drawer use). */
function koMonthDay(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  return `${m}월 ${d}일`;
}

function grid(page: Page) {
  return page.getByRole("slider", { name: ko.timeline.gridLabel });
}

async function clickGridColumn(page: Page, index: number): Promise<void> {
  const slider = grid(page);
  const max = Number(await slider.getAttribute("aria-valuemax"));
  const box = (await slider.boundingBox())!;
  const columns = max + 1;
  await page.mouse.click(box.x + ((index + 0.5) * box.width) / columns, box.y + box.height / 2);
}

test.describe("Timeline", () => {
  test.beforeEach(() => reseed("transition-60"));

  test("14D / 30D / 90D range switching resizes the grid; the first column is today-(N-1)", async ({ page }) => {
    const today = seoulToday();
    const logsFetch = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/logs");
    await gotoSettled(page, "/timeline");
    // One fetch covers the widest range; switching is client-side.
    const fetched = new URL((await logsFetch).url());
    expect(fetched.searchParams.get("to")).toBe(today);
    expect(fetched.searchParams.get("from")! <= addDays(today, -89)).toBe(true);

    const range = page.getByRole("radiogroup", { name: ko.timeline.rangeLabel });
    await expect(range.getByRole("radio", { name: ko.timeline.range(14) })).toBeChecked();
    await expect(grid(page)).toHaveAttribute("aria-valuemax", "13");
    await expect(grid(page)).toHaveAttribute("aria-valuenow", "13");

    for (const n of [30, 90, 14]) {
      await range.getByRole("radio", { name: ko.timeline.range(n) }).click();
      await expect(range.getByRole("radio", { name: ko.timeline.range(n) })).toBeChecked();
      await expect(range.getByRole("radio", { checked: true })).toHaveCount(1);
      await expect(grid(page)).toHaveAttribute("aria-valuemax", String(n - 1));
      await clickGridColumn(page, 0);
      const drawer = page.getByRole("dialog", { name: new RegExp(koMonthDay(addDays(today, -(n - 1)))) });
      await expect(drawer).toBeVisible();
      await drawer.getByRole("button", { name: ko.common.close }).click();
      await expect(drawer).toHaveCount(0);
    }
    // 90D shows older regimens too (Batch #1 ended ~26 days ago, outside 14D).
    const list = page.getByRole("list", { name: ko.timeline.regimensHeading });
    await expect(list.getByText("한약 Batch #1")).toHaveCount(0);
    await range.getByRole("radio", { name: ko.timeline.range(90) }).click();
    await expect(list.getByText("한약 Batch #1")).toBeVisible();
  });

  test("the grid is exactly one ARIA slider; clicking a column opens that day's drawer and edits persist", async ({ page }) => {
    const today = seoulToday();
    await gotoSettled(page, "/timeline");
    await expect(page.getByRole("slider")).toHaveCount(1);

    const target = addDays(today, -3); // column index 10 of 0..13
    await clickGridColumn(page, 10);
    const drawer = page.getByRole("dialog", { name: new RegExp(koMonthDay(target)) });
    await expect(drawer).toBeVisible();
    await expect(grid(page)).toHaveAttribute("aria-valuetext", new RegExp(`^${koMonthDay(target)}`));

    const hanYak = drawer.getByRole("radiogroup", { name: ko.checkIn.hanYakDayLabel });
    const energy = drawer.getByRole("radiogroup", { name: ko.checkIn.energyLabel });
    let put = waitForLogPut(page, target);
    await hanYak.getByRole("radio", { name: ko.checkIn.hanYakTwo, exact: true }).click();
    expect((await put).request().postDataJSON()).toMatchObject({ hanYakDoses: 2 });
    put = waitForLogPut(page, target);
    await energy.getByRole("radio", { name: ko.checkIn.energyGood }).click();
    await put;

    await drawer.getByRole("button", { name: ko.common.close }).click();
    await expect(drawer).toHaveCount(0);

    await page.reload();
    await page.waitForLoadState("networkidle");
    await clickGridColumn(page, 10);
    const reopened = page.getByRole("dialog", { name: new RegExp(koMonthDay(target)) });
    await expect(reopened).toBeVisible();
    await expect(reopened.getByRole("radiogroup", { name: ko.checkIn.hanYakDayLabel }).getByRole("radio", { name: ko.checkIn.hanYakTwo, exact: true })).toBeChecked();
    await expect(reopened.getByRole("radiogroup", { name: ko.checkIn.energyLabel }).getByRole("radio", { name: ko.checkIn.energyGood })).toBeChecked();

    const log = (await getToday(page, target)).log!;
    expect(log.hanYakDoses).toBe(2);
    expect(log.energyLevel).toBe(3);
  });

  test("keyboard: focus the slider, ArrowLeft moves one day, Enter opens the drawer; Escape closes it", async ({ page }) => {
    const today = seoulToday();
    await gotoSettled(page, "/timeline");
    const slider = grid(page);
    await slider.focus();
    await expect(slider).toBeFocused();
    await expect(slider).toHaveAttribute("aria-valuetext", new RegExp(`^${koMonthDay(today)}`));
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(slider).toHaveAttribute("aria-valuenow", "11");
    const target = addDays(today, -2);
    await expect(slider).toHaveAttribute("aria-valuetext", new RegExp(`^${koMonthDay(target)}`));
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", { name: new RegExp(koMonthDay(target)) });
    await expect(drawer).toBeVisible();

    const put = waitForLogPut(page, target);
    await drawer.getByRole("radiogroup", { name: ko.checkIn.cycleLabel }).getByRole("radio", { name: ko.checkIn.cycleCramps }).click();
    await put;
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    expect((await getToday(page, target)).log?.cycleSignal).toBe("cramps");
  });

  test("+ Add / Switch Regimen: Switch closes the old regimen the day before and adds exactly one new regimen", async ({ page }) => {
    const today = seoulToday();
    const before = await (async () => {
      await gotoSettled(page, "/timeline");
      return getRegimens(page);
    })();
    const batch2 = before.find((r) => r.label === "한약 Batch #2")!;
    expect(batch2.endedAt).toBeNull();

    await page.getByRole("button", { name: ko.timeline.addSwitch }).click();
    const sheet = page.getByRole("dialog", { name: ko.regimenSheet.title });
    await sheet.getByRole("radio", { name: ko.regimenSheet.modeSwitch }).click();
    await sheet.getByRole("radiogroup", { name: ko.regimenSheet.switchFromLabel }).getByRole("radio", { name: "한약 Batch #2" }).click();
    await expect(sheet.getByText(ko.regimenSheet.switchHint(koMonthDay(addDays(today, -1))))).toBeVisible();
    await sheet.getByRole("radiogroup", { name: ko.regimenSheet.typeLabel }).getByRole("radio", { name: ko.regimenTypes.han_yak }).click();
    await sheet.getByRole("textbox", { name: ko.regimenSheet.nameLabel }).fill("한약 Batch #3");
    await expect(sheet.getByLabel(ko.regimenSheet.startLabel, { exact: true })).toHaveValue(today);
    await sheet.getByRole("button", { name: ko.regimenSheet.save }).click();
    await expect(sheet).toHaveCount(0);

    const after = await getRegimens(page);
    expect(after).toHaveLength(before.length + 1);
    const batch3 = after.filter((r) => r.label === "한약 Batch #3");
    expect(batch3).toHaveLength(1);
    expect(batch3[0]).toMatchObject({ type: "han_yak", startedAt: today, endedAt: null });
    const closed = after.find((r) => r.id === batch2.id)!;
    expect(closed.endedAt).toBe(addDays(today, -1));
    // Nothing else changed.
    for (const r of before.filter((x) => x.id !== batch2.id)) {
      expect(after.find((x) => x.id === r.id)).toEqual(r);
    }
    const list = page.getByRole("list", { name: ko.timeline.regimensHeading });
    await expect(list.getByText("한약 Batch #3")).toBeVisible();
  });

  test("+ Add / Switch Regimen: a double-tap on Save does not create duplicates", async ({ page }) => {
    await gotoSettled(page, "/timeline");
    const before = await getRegimens(page);
    await page.getByRole("button", { name: ko.timeline.addSwitch }).click();
    const sheet = page.getByRole("dialog", { name: ko.regimenSheet.title });
    await sheet.getByRole("radio", { name: ko.regimenSheet.modeSwitch }).click();
    await sheet.getByRole("radiogroup", { name: ko.regimenSheet.switchFromLabel }).getByRole("radio", { name: "한약 Batch #2" }).click();
    await sheet.getByRole("textbox", { name: ko.regimenSheet.nameLabel }).fill("한약 Batch #3");
    await sheet.getByRole("button", { name: ko.regimenSheet.save }).dblclick();
    await expect(sheet).toHaveCount(0);
    await page.waitForLoadState("networkidle");
    const after = await getRegimens(page);
    expect(after.filter((r) => r.label === "한약 Batch #3")).toHaveLength(1);
    expect(after).toHaveLength(before.length + 1);
  });
});
