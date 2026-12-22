/**
 * SPEC §9 Milestone 4 flow (390x844): login → tap 2 check-in chips → submit a
 * Korean brain-dump note → chips persist across reload → view timeline →
 * generate & inspect the 한의원 and OB/GYN briefs.
 */
import {
  NO_SESSION,
  expect,
  getToday,
  gotoSettled,
  loginViaUi,
  mainHeading,
  reseed,
  seoulToday,
  strings,
  test,
  waitForLogPut,
} from "./fixtures";

const ko = strings.ko;

test.use({ storageState: NO_SESSION });

test("login → 2 chips → Korean note → persists → timeline → 한의원 + OB/GYN briefs", async ({ page }) => {
  reseed("transition-60");
  const today = seoulToday();

  await gotoSettled(page, "/");
  expect(new URL(page.url()).pathname).toBe("/login");
  await loginViaUi(page);
  await page.waitForURL((u) => u.pathname === "/");
  await page.waitForLoadState("networkidle");
  const state = await getToday(page, today);
  const dayN = state.amenorrheaState.daysWithoutNaturalBleed!;
  await expect(mainHeading(page)).toHaveText(ko.today.dayWithLabel(dayN, state.headerRegimenLabel!));

  // Two tap chips.
  const main = page.getByRole("main");
  let put = waitForLogPut(page, today);
  await main.getByRole("radiogroup", { name: ko.checkIn.energyLabel }).getByRole("radio", { name: ko.checkIn.energySteady }).click();
  await put;
  put = waitForLogPut(page, today);
  await main.getByRole("group", { name: ko.checkIn.bodyLabel }).getByRole("button", { name: ko.checkIn.bodyColdBelly }).click();
  await put;

  // Korean brain-dump note.
  const note = "아침 한약만 먹음, 오후에 좀 피곤함";
  await page.getByRole("textbox", { name: ko.note.label }).fill(note);
  const parsed = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/parse-note");
  await page.getByRole("button", { name: ko.note.submit }).click();
  const body = (await (await parsed).json()) as { status: string; log: { hanYakDoses: number; energyLevel: number } };
  expect(body.status).toBe("parsed");
  expect(body.log.hanYakDoses).toBe(1);
  await expect(page.getByRole("group", { name: ko.note.parsedHeading })).toBeVisible();

  // Persist across reload.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(main.getByRole("radiogroup", { name: ko.checkIn.hanYakLabel }).getByRole("radio", { name: ko.checkIn.hanYakOne, exact: true })).toBeChecked();
  await expect(main.getByRole("group", { name: ko.checkIn.bodyLabel }).getByRole("button", { name: ko.checkIn.bodyColdBelly })).toHaveAttribute("aria-pressed", "true");
  await expect(main.getByRole("radiogroup", { name: ko.checkIn.energyLabel }).getByRole("radio", { checked: true })).toHaveCount(1);
  await expect(page.getByRole("listitem").filter({ hasText: note })).toBeVisible();

  // Timeline: today's column reflects the new log.
  await page.getByRole("navigation", { name: ko.nav.label }).getByRole("link", { name: ko.nav.timeline }).click();
  await page.waitForURL((u) => u.pathname === "/timeline");
  await expect(mainHeading(page)).toHaveText(ko.timeline.title);
  const slider = page.getByRole("slider", { name: ko.timeline.gridLabel });
  await expect(slider).toHaveAttribute("aria-valuetext", new RegExp(ko.parsed.hanYak(1).replace(/\s+/g, "\\s*")));

  // Briefs.
  await page.getByRole("navigation", { name: ko.nav.label }).getByRole("link", { name: ko.nav.briefs }).click();
  await page.waitForURL((u) => u.pathname === "/briefs");
  for (const [heading, button, type] of [
    [ko.briefs.hanuiwonHeading, ko.briefs.prepareHanuiwon, "hanuiwon_visit"],
    [ko.briefs.obgynHeading, ko.briefs.prepareObgyn, "obgyn_visit"],
  ] as const) {
    const sec = page.getByRole("region", { name: heading });
    const resP = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/briefs/clinic");
    await sec.getByRole("button", { name: button }).click();
    const res = await resP;
    expect(res.status()).toBe(200);
    const brief = ((await res.json()) as { brief: { briefType: string; computedStats: { daysWithoutNaturalBleed: number; pillStopDate: string | null } } }).brief;
    expect(brief.briefType).toBe(type);
    expect(brief.computedStats.daysWithoutNaturalBleed).toBe(dayN);
    const article = sec.getByRole("article", { name: ko.briefs.documentLabel(heading) });
    await expect(article).toBeVisible();
    await expect(article.locator("table").first()).toBeVisible();
    await expect(article).toContainText(`${dayN}일`);
    if (type === "obgyn_visit") {
      expect(brief.computedStats.pillStopDate).toBe(state.amenorrheaState.anchorDate);
      await expect(article).toContainText(brief.computedStats.pillStopDate!);
    }
    await expect(sec.getByRole("button", { name: ko.briefs.copy })).toBeVisible();
    await expect(sec.getByRole("button", { name: ko.briefs.print })).toBeVisible();
  }
});
