/**
 * A guided tour through every user-visible state of the app (all 5 screens,
 * open drawer and sheets, generated briefs, banner, soft-info, empty data, 404),
 * calling `visit(stateName, page)` at each stop. Used by the zero-guilt,
 * tap-target and KR/EN audits.
 */
import type { Browser, Page } from "@playwright/test";
import { BASE_URL } from "./env";
import {
  NO_SESSION,
  addDays,
  apiJson,
  clearAllData,
  expect,
  gotoSettled,
  loginViaUi,
  reseed,
  seoulToday,
  setLanguageCookie,
  strings,
  type Locale,
  type RegimenDto,
} from "./fixtures";

export type Visit = (state: string, page: Page) => Promise<void>;

export async function tour(browser: Browser, page: Page, locale: Locale, visit: Visit): Promise<void> {
  const t = strings[locale];
  const today = seoulToday();

  // ---------------------------------------------------------------- login
  const anon = await browser.newContext({
    baseURL: BASE_URL,
    viewport: { width: 390, height: 844 },
    timezoneId: "Asia/Seoul",
    locale: "ko-KR",
    serviceWorkers: "block",
    storageState: NO_SESSION,
  });
  try {
    if (locale === "en") await setLanguageCookie(anon, "en");
    const lp = await anon.newPage();
    await gotoSettled(lp, "/login");
    await visit("login", lp);
    await loginViaUi(lp, "not-the-right-passcode", locale);
    await expect(lp.getByRole("alert").filter({ hasText: t.login.invalid })).toBeVisible();
    await visit("login (wrong passcode)", lp);
  } finally {
    await anon.close();
  }

  if (locale === "en") await setLanguageCookie(page.context(), "en");

  // ------------------------------------------------------- guardrail data
  reseed("guardrail-92");
  await gotoSettled(page, "/");
  await expect(page.getByRole("region", { name: t.banner.label })).toBeVisible();
  await visit("today (Day 92 banner)", page);

  await page.getByRole("button", { name: t.supplements.toggle, exact: true }).click();
  await expect(page.getByRole("group", { name: t.supplements.panelLabel })).toBeVisible();
  await visit("today (+ supplement open)", page);

  await page.getByRole("main").getByRole("radiogroup", { name: t.checkIn.hanYakLabel }).getByRole("radio", { name: t.checkIn.hanYakOne, exact: true }).click();
  await page.getByRole("textbox", { name: t.note.label }).fill("저녁 한약도 먹음, 손발 차가움");
  await page.getByRole("button", { name: t.note.submit }).click();
  await expect(page.getByRole("heading", { name: t.note.parsedHeading })).toBeVisible();
  await visit("today (parsed chips + saved notes)", page);

  await page.getByRole("group", { name: t.today.dateNavLabel }).getByRole("button", { name: t.today.yesterdayLabel, exact: true }).click();
  await expect(page.getByRole("group", { name: t.today.dateNavLabel }).getByRole("button", { name: t.today.todayLabel, exact: true })).toBeVisible();
  await visit("today (yesterday)", page);

  // ------------------------------------------------------------ timeline
  await gotoSettled(page, "/timeline");
  await visit("timeline (14D)", page);
  await page.getByRole("radiogroup", { name: t.timeline.rangeLabel }).getByRole("radio", { name: t.timeline.range(90) }).click();
  await visit("timeline (90D)", page);

  const slider = page.getByRole("slider");
  await slider.focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("dialog");
  await expect(drawer).toBeVisible();
  const drawerSupp = drawer.getByRole("button", { name: t.supplements.toggle, exact: true });
  if (await drawerSupp.count()) await drawerSupp.click();
  await visit("timeline (day drawer open)", page);
  await drawer.getByRole("button", { name: t.common.close }).first().click();
  await expect(drawer).toHaveCount(0);

  await page.getByRole("button", { name: t.timeline.addSwitch }).click();
  const sheet = page.getByRole("dialog", { name: t.regimenSheet.title });
  await expect(sheet).toBeVisible();
  await visit("timeline (regimen sheet: add)", page);
  await sheet.getByRole("radiogroup", { name: t.regimenSheet.typeLabel }).getByRole("radio", { name: t.regimenTypes.western_med }).click();
  await visit("timeline (regimen sheet: add western med)", page);
  await sheet.getByRole("radio", { name: t.regimenSheet.modeSwitch }).click();
  await visit("timeline (regimen sheet: switch)", page);
  await sheet.getByRole("button", { name: t.common.close }).first().click();
  await expect(sheet).toHaveCount(0);

  // -------------------------------------------------------------- briefs
  await gotoSettled(page, "/briefs");
  await visit("briefs (initial)", page);
  for (const [heading, button] of [
    [t.briefs.weeklyHeading, t.briefs.weeklyPrepare],
    [t.briefs.hanuiwonHeading, t.briefs.prepareHanuiwon],
    [t.briefs.obgynHeading, t.briefs.prepareObgyn],
  ] as const) {
    const sec = page.getByRole("region", { name: heading });
    const done = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/api/briefs/"));
    await sec.getByRole("button", { name: button }).click();
    await done;
  }
  await expect(page.getByRole("main").getByRole("article")).toHaveCount(3);
  await visit("briefs (weekly + 한의원 + OB/GYN generated)", page);
  await page.reload();
  await page.waitForLoadState("networkidle");
  const ob = page.getByRole("region", { name: t.briefs.obgynHeading });
  await ob.getByRole("button", { name: t.briefs.prepareObgyn }).click();
  await expect(ob.getByRole("button", { name: t.briefs.regenerate })).toBeVisible();
  await visit("briefs (cached hint + regenerate)", page);

  // ------------------------------------------------------------ settings
  await gotoSettled(page, "/settings");
  await visit("settings", page);
  const regimens = (await apiJson<{ regimens: RegimenDto[] }>(page, "GET", "/api/regimens")).regimens;
  const ongoing = regimens.find((r) => r.endedAt === null)!;
  await page.getByRole("button", { name: t.settings.editLabel(ongoing.label) }).click();
  const edit = page.getByRole("dialog", { name: t.regimenEdit.title });
  await expect(edit).toBeVisible();
  await visit("settings (edit sheet, ongoing)", page);
  await edit.getByRole("switch", { name: t.regimenEdit.ongoingLabel }).click();
  await expect(edit.getByLabel(t.regimenEdit.endLabel, { exact: true })).toBeVisible();
  await visit("settings (edit sheet, end date)", page);
  await edit.getByRole("button", { name: t.common.close }).first().click();
  await expect(edit).toHaveCount(0);
  const settingsAdd = page.getByRole("button", { name: t.timeline.addSwitch });
  if (await settingsAdd.count()) {
    await settingsAdd.click();
    await expect(page.getByRole("dialog", { name: t.regimenSheet.title })).toBeVisible();
    await visit("settings (regimen sheet)", page);
    await page.getByRole("dialog", { name: t.regimenSheet.title }).getByRole("button", { name: t.common.close }).first().click();
  }

  // ------------------------------------------------------------------ 404
  await gotoSettled(page, "/this-page-does-not-exist");
  await visit("404 page", page);

  // ----------------------------------------------- soft_info (Day 80) data
  await clearAllData();
  await apiJson(page, "PUT", `/api/logs/${addDays(today, -80)}`, { cycleSignal: "natural_period" });
  await gotoSettled(page, "/briefs");
  await expect(page.getByText(t.briefs.softInfo(80))).toBeVisible();
  await visit("briefs (soft_info Day 80)", page);
  await gotoSettled(page, "/");
  await visit("today (Day 80, no regimen)", page);

  // ------------------------------------------------------------ no data
  await clearAllData();
  for (const url of ["/", "/timeline", "/briefs", "/settings"]) {
    await gotoSettled(page, url);
    await visit(`${url} (no data at all)`, page);
  }
}

/** User-entered strings (labels, clinics, tags, notes, supplements) to exclude from copy scans. */
export async function collectUserData(page: Page): Promise<string[]> {
  const regimens = (await apiJson<{ regimens: RegimenDto[] }>(page, "GET", "/api/regimens")).regimens;
  const logs = (
    await apiJson<{ logs: Array<{ rawNote: string | null; supplementsTaken: string[] }> }>(
      page,
      "GET",
      `/api/logs?from=${addDays(seoulToday(), -120)}&to=${seoulToday()}`,
    )
  ).logs;
  const out = new Set<string>();
  for (const r of regimens) {
    out.add(r.label);
    if (r.clinicName) out.add(r.clinicName);
    for (const tag of r.focusTags) out.add(tag);
    if (r.notes) out.add(r.notes);
  }
  for (const l of logs) {
    for (const line of (l.rawNote ?? "").split(/\n+/)) if (line.trim()) out.add(line.trim());
    for (const s of l.supplementsTaken) out.add(s);
  }
  out.add("저녁 한약도 먹음, 손발 차가움");
  return [...out].sort((a, b) => b.length - a.length);
}

export function stripAll(text: string, needles: string[]): string {
  let out = text;
  for (const n of needles) out = out.split(n).join(" ");
  return out;
}
