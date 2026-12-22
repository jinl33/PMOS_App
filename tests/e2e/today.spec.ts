/**
 * §2 Today (/): calm header per scenario, null-day header, guardrail banner
 * (KO/EN, dismiss for 7 days), soft_info stays off Home, 한약 absolute writes
 * over a stored 3, chips persist, supplements collapsed, note bar, fallback,
 * Yesterday/Today switcher.
 */
import type { Page } from "@playwright/test";
import {
  BEARER,
  addDays,
  apiJson,
  bareRequest,
  clearAllData,
  expect,
  findRedColors,
  getToday,
  gotoSettled,
  mainHeading,
  reseed,
  seoulToday,
  setLanguageCookie,
  strings,
  test,
  waitForLogPut,
} from "./fixtures";

const ko = strings.ko;
const en = strings.en;

/** SPEC §4.1 exact wording of the Day 90+ banner (EN). */
const SPEC_BANNER_EN = (n: number) =>
  `It has been ${n} days without a natural period. Alongside continuing your current 한약 care, medical guidelines recommend checking in with an OB/GYN for a quick uterine lining check.`;

function hanYakGroup(page: Page) {
  return page.getByRole("main").getByRole("radiogroup", { name: ko.checkIn.hanYakLabel });
}

async function bearerIncrement(times: number): Promise<Array<{ hanYakDoses: number | null; capped: boolean }>> {
  const rq = await bareRequest();
  const out: Array<{ hanYakDoses: number | null; capped: boolean }> = [];
  try {
    for (let i = 0; i < times; i++) {
      const res = await rq.post("/api/logs/quick", { data: { action: "increment_han_yak" }, headers: BEARER });
      expect(res.status(), await res.text()).toBe(200);
      const body = (await res.json()) as { log: { hanYakDoses: number | null }; capped: boolean };
      out.push({ hanYakDoses: body.log.hanYakDoses, capped: body.capped });
    }
  } finally {
    await rq.dispose();
  }
  return out;
}

test.describe("Today header", () => {
  test("transition-60: header reads 'Day 60 · <regimen label>' and matches the API", async ({ page }) => {
    reseed("transition-60");
    await gotoSettled(page, "/");
    const state = await getToday(page);
    expect(state.amenorrheaState.daysWithoutNaturalBleed).toBe(60);
    expect(state.amenorrheaState.anchorType).toBe("pill_stop");
    expect(state.headerRegimenLabel).toBeTruthy();
    await expect(mainHeading(page)).toHaveText(ko.today.dayWithLabel(60, state.headerRegimenLabel!));
    // No guardrail banner below Day 75.
    await expect(page.getByRole("region", { name: ko.banner.label })).toHaveCount(0);
  });

  test("guardrail-92: header 'Day 92 · <label>' and the terracotta banner uses the exact SPEC wording with the same number (KO + EN)", async ({ page, context }) => {
    reseed("guardrail-92");
    await gotoSettled(page, "/");
    const state = await getToday(page);
    expect(state.amenorrheaState.daysWithoutNaturalBleed).toBe(92);
    expect(state.amenorrheaState.guardrailLevel).toBe("obgyn_check_nudge");
    const heading = mainHeading(page);
    await expect(heading).toHaveText(ko.today.dayWithLabel(92, state.headerRegimenLabel!));

    const banner = page.getByRole("region", { name: ko.banner.label });
    await expect(banner).toBeVisible();
    await expect(banner.getByText(ko.banner.obgynNudge(92), { exact: true })).toBeVisible();
    const headerN = Number((await heading.innerText()).match(/Day (\d+)/)![1]);
    const bannerN = Number((await banner.innerText()).match(/(\d+)일/)![1]);
    expect(bannerN).toBe(headerN);

    // Calm terracotta tint: some background/border in the banner has the terracotta hue; nothing red.
    const tint = await banner.evaluate((root) => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      const hue = (css: string) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = "rgba(0,0,0,0)";
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
        if (a < 10) return null;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        if (max - min < 8) return null;
        let h = max === r ? ((g - b) / (max - min)) % 6 : max === g ? (b - r) / (max - min) + 2 : (r - g) / (max - min) + 4;
        h = (h * 60 + 360) % 360;
        return h;
      };
      const hues: number[] = [];
      for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
        const cs = getComputedStyle(el);
        for (const v of [cs.backgroundColor, cs.borderTopColor, cs.borderLeftColor]) {
          const h = hue(v);
          if (h !== null) hues.push(h);
        }
      }
      return hues;
    });
    expect(tint.some((h) => h >= 18 && h <= 34), `banner hues ${JSON.stringify(tint)}`).toBe(true);
    expect(await findRedColors(page)).toEqual([]);

    await setLanguageCookie(context, "en");
    await gotoSettled(page, "/");
    await expect(mainHeading(page)).toHaveText(en.today.dayWithLabel(92, state.headerRegimenLabel!));
    const bannerEn = page.getByRole("region", { name: en.banner.label });
    await expect(bannerEn.getByText(SPEC_BANNER_EN(92), { exact: true })).toBeVisible();
    expect(en.banner.obgynNudge(92)).toBe(SPEC_BANNER_EN(92));
  });

  test("guardrail banner dismissal survives reloads and returns after 7 days", async ({ page, context }) => {
    reseed("guardrail-92");
    await gotoSettled(page, "/");
    const banner = page.getByRole("region", { name: ko.banner.label });
    await expect(banner).toBeVisible();
    await banner.getByRole("button", { name: ko.banner.dismiss }).click();
    await expect(banner).toHaveCount(0);

    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(mainHeading(page)).toContainText("Day 92");
    await expect(page.getByRole("region", { name: ko.banner.label })).toHaveCount(0);

    const second = await context.newPage();
    await gotoSettled(second, "/");
    await expect(mainHeading(second)).toContainText("Day 92");
    await expect(second.getByRole("region", { name: ko.banner.label })).toHaveCount(0);
    await second.close();

    // Six days later: still hidden. Eight days later: shown again (Day 100).
    const later6 = await context.newPage();
    await later6.clock.setSystemTime(Date.now() + 6 * 86_400_000);
    await gotoSettled(later6, "/");
    await expect(mainHeading(later6)).toContainText("Day 98");
    await expect(later6.getByRole("region", { name: ko.banner.label })).toHaveCount(0);
    await later6.close();

    const later8 = await context.newPage();
    await later8.clock.setSystemTime(Date.now() + 8 * 86_400_000);
    await gotoSettled(later8, "/");
    await expect(mainHeading(later8)).toContainText("Day 100");
    await expect(later8.getByRole("region", { name: ko.banner.label }).getByText(ko.banner.obgynNudge(100))).toBeVisible();
    await later8.close();
  });

  test("soft_info (Day 80): no Home banner; /briefs shows the calm informational note with the same number; header 'Day 80' alone when no regimen", async ({ page, context }) => {
    await clearAllData();
    const today = seoulToday();
    await apiJson(page, "PUT", `/api/logs/${addDays(today, -80)}`, { cycleSignal: "natural_period" });
    await gotoSettled(page, "/");
    const state = await getToday(page);
    expect(state.amenorrheaState.anchorType).toBe("natural_period");
    expect(state.amenorrheaState.daysWithoutNaturalBleed).toBe(80);
    expect(state.amenorrheaState.guardrailLevel).toBe("soft_info");
    expect(state.headerRegimenLabel).toBeNull();
    await expect(mainHeading(page)).toHaveText(ko.today.dayOnly(80));
    await expect(page.getByRole("region", { name: ko.banner.label })).toHaveCount(0);
    await expect(page.getByText(ko.banner.obgynNudge(80))).toHaveCount(0);

    await gotoSettled(page, "/briefs");
    await expect(page.getByText(ko.briefs.softInfo(80), { exact: true })).toBeVisible();

    await setLanguageCookie(context, "en");
    await gotoSettled(page, "/briefs");
    await expect(page.getByText(en.briefs.softInfo(80), { exact: true })).toBeVisible();
    await gotoSettled(page, "/");
    await expect(mainHeading(page)).toHaveText(en.today.dayOnly(80));
  });

  test("no data at all: calm neutral title, no Day text, no banner", async ({ page, context }) => {
    await clearAllData();
    await gotoSettled(page, "/");
    const state = await getToday(page);
    expect(state.amenorrheaState.daysWithoutNaturalBleed).toBeNull();
    await expect(mainHeading(page)).toHaveText(ko.today.neutralTitle);
    await expect(mainHeading(page)).not.toContainText("Day");
    await expect(page.getByRole("region", { name: ko.banner.label })).toHaveCount(0);

    await setLanguageCookie(context, "en");
    await gotoSettled(page, "/");
    await expect(mainHeading(page)).toHaveText(en.today.neutralTitle);
  });

  test("active pill regimen (created via the UI sheet, only regimen): header shows ONLY the pill label", async ({ page }) => {
    await clearAllData();
    const label = "피임약 복용 중";
    await addRegimenViaTimelineSheet(page, { typeName: ko.regimenTypes.western_med, label, start: addDays(seoulToday(), -30), pill: true });

    await gotoSettled(page, "/");
    const state = await getToday(page);
    expect(state.amenorrheaState.countSuppressedReason).toBe("active_pill_regimen");
    expect(state.amenorrheaState.daysWithoutNaturalBleed).toBeNull();
    expect(state.amenorrheaState.guardrailLevel).toBe("none");
    const heading = mainHeading(page);
    await expect(heading).toHaveText(label);
    const text = (await heading.innerText()).trim();
    expect(text).not.toMatch(/Day/);
    expect(text).not.toMatch(/[·—–-]\s*$|^\s*[·—–-]/);
    expect(text).not.toContain("·");
    await expect(page.getByRole("region", { name: ko.banner.label })).toHaveCount(0);
  });

  test("active pill regimen alongside 한약 (transition-60 + new pill): header is exactly headerRegimenLabel, no Day/dash/dot", async ({ page }) => {
    reseed("transition-60");
    await addRegimenViaTimelineSheet(page, {
      typeName: ko.regimenTypes.western_med,
      label: "Pill restarted",
      start: addDays(seoulToday(), -3),
      pill: true,
    });
    await gotoSettled(page, "/");
    const state = await getToday(page);
    expect(state.amenorrheaState.countSuppressedReason).toBe("active_pill_regimen");
    expect(state.headerRegimenLabel).toBeTruthy();
    const heading = mainHeading(page);
    await expect(heading).toHaveText(state.headerRegimenLabel!);
    const text = (await heading.innerText()).trim();
    expect(text).not.toMatch(/\bDay\b/);
    expect(text).not.toContain("·");
    expect(text).not.toMatch(/^[—–-]|[—–-]$/);
  });
});

async function addRegimenViaTimelineSheet(
  page: Page,
  opts: { typeName: string; label: string; start: string; pill?: boolean },
): Promise<void> {
  await gotoSettled(page, "/timeline");
  await page.getByRole("button", { name: ko.timeline.addSwitch }).click();
  const sheet = page.getByRole("dialog", { name: ko.regimenSheet.title });
  await expect(sheet).toBeVisible();
  const add = sheet.getByRole("radio", { name: ko.regimenSheet.modeAdd });
  if (await add.count()) await add.click();
  await sheet.getByRole("radiogroup", { name: ko.regimenSheet.typeLabel }).getByRole("radio", { name: opts.typeName }).click();
  await sheet.getByRole("textbox", { name: ko.regimenSheet.nameLabel }).fill(opts.label);
  await sheet.getByLabel(ko.regimenSheet.startLabel, { exact: true }).fill(opts.start);
  if (opts.pill) {
    const pill = sheet.getByLabel(ko.regimenSheet.pillLabel);
    await pill.click();
    await expect(pill).toBeChecked();
  }
  const posted = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/regimens");
  await sheet.getByRole("button", { name: ko.regimenSheet.save }).click();
  expect((await posted).status()).toBeLessThan(300);
  await expect(sheet).toHaveCount(0);
}

test.describe("Today check-in", () => {
  test.beforeEach(() => reseed("transition-60"));

  test("한약 None/1/2 are absolute writes that overwrite a stored 3 (reached via bearer quick-log; 4th call is capped)", async ({ page }) => {
    const today = seoulToday();
    const calls = await bearerIncrement(4);
    expect(calls.map((c) => c.hanYakDoses)).toEqual([1, 2, 3, 3]);
    expect(calls.map((c) => c.capped)).toEqual([false, false, false, true]);

    for (const [option, value, toThree] of [
      [ko.checkIn.hanYakOne, 1, 0],
      [ko.checkIn.hanYakNone, 0, 2],
      [ko.checkIn.hanYakTwo, 2, 3],
    ] as const) {
      if (toThree) {
        const more = await bearerIncrement(toThree);
        expect(more.at(-1)!.hanYakDoses).toBe(3);
      }
      await gotoSettled(page, "/");
      // Stored 3: neutral read-only indicator, no option checked.
      await expect(page.getByText(ko.checkIn.hanYakThree)).toBeVisible();
      await expect(hanYakGroup(page).getByRole("radio", { checked: true })).toHaveCount(0);

      const put = waitForLogPut(page, today);
      await hanYakGroup(page).getByRole("radio", { name: option, exact: true }).click();
      const res = await put;
      expect(res.request().postDataJSON()).toMatchObject({ hanYakDoses: value });
      expect(((await res.json()) as { log: { hanYakDoses: number } }).log.hanYakDoses).toBe(value);
      await expect(hanYakGroup(page).getByRole("radio", { name: option, exact: true })).toBeChecked();
      await expect(page.getByText(ko.checkIn.hanYakThree)).toHaveCount(0);

      await page.reload();
      await page.waitForLoadState("networkidle");
      await expect(hanYakGroup(page).getByRole("radio", { name: option, exact: true })).toBeChecked();
      expect((await getToday(page, today)).log?.hanYakDoses).toBe(value);
    }
  });

  test("Energy, Body Feel chips and Cycle Signal persist after reload; digestion chips are mutually exclusive", async ({ page }) => {
    const today = seoulToday();
    await gotoSettled(page, "/");
    const main = page.getByRole("main");
    const energy = main.getByRole("radiogroup", { name: ko.checkIn.energyLabel });
    const body = main.getByRole("group", { name: ko.checkIn.bodyLabel });
    const cycle = main.getByRole("radiogroup", { name: ko.checkIn.cycleLabel });

    let put = waitForLogPut(page, today);
    await energy.getByRole("radio", { name: ko.checkIn.energyGood }).click();
    await put;
    put = waitForLogPut(page, today);
    await body.getByRole("button", { name: ko.checkIn.bodyColdHands }).click();
    await put;
    put = waitForLogPut(page, today);
    await body.getByRole("button", { name: ko.checkIn.bodyPoorSleep }).click();
    await put;
    put = waitForLogPut(page, today);
    await body.getByRole("button", { name: ko.checkIn.bodyWarmGood }).click();
    await put;
    put = waitForLogPut(page, today);
    await body.getByRole("button", { name: ko.checkIn.bodyBloated }).click();
    await put;
    put = waitForLogPut(page, today);
    await cycle.getByRole("radio", { name: ko.checkIn.cycleSpotting }).click();
    await put;

    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(energy.getByRole("radio", { name: ko.checkIn.energyGood })).toBeChecked();
    await expect(body.getByRole("button", { name: ko.checkIn.bodyColdHands })).toHaveAttribute("aria-pressed", "true");
    await expect(body.getByRole("button", { name: ko.checkIn.bodyPoorSleep })).toHaveAttribute("aria-pressed", "true");
    await expect(body.getByRole("button", { name: ko.checkIn.bodyBloated })).toHaveAttribute("aria-pressed", "true");
    await expect(body.getByRole("button", { name: ko.checkIn.bodyWarmGood })).toHaveAttribute("aria-pressed", "false");
    await expect(body.getByRole("button", { name: ko.checkIn.bodyColdBelly })).toHaveAttribute("aria-pressed", "false");
    await expect(cycle.getByRole("radio", { name: ko.checkIn.cycleSpotting })).toBeChecked();

    const log = (await getToday(page, today)).log!;
    expect(log.energyLevel).toBe(3);
    expect(log.cycleSignal).toBe("spotting");
    expect(log.bodySignals).toMatchObject({ cold_hands_feet: true, sleep: "poor", bloating: true, digestion: "poor" });
  });

  test("supplements stay hidden until '+ 영양제' is opened; a tapped supplement persists", async ({ page }) => {
    const today = seoulToday();
    await gotoSettled(page, "/");
    const toggle = page.getByRole("button", { name: ko.supplements.toggle, exact: true });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    for (const name of [ko.supplements.inositol, ko.supplements.vitaminD, ko.supplements.magnesium]) {
      await expect(page.getByRole("button", { name })).toHaveCount(0);
    }
    await expect(page.getByRole("checkbox")).toHaveCount(0);
    await expect(page.locator("input[type=checkbox]:visible")).toHaveCount(0);

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const panel = page.getByRole("group", { name: ko.supplements.panelLabel });
    await expect(panel).toBeVisible();
    const put = waitForLogPut(page, today);
    await panel.getByRole("button", { name: ko.supplements.magnesium }).click();
    await put;
    // Stored under its canonical name; shown localized.
    expect((await getToday(page, today)).log?.supplementsTaken).toHaveLength(1);

    await page.reload();
    await page.waitForLoadState("networkidle");
    // Collapsed again by default; the chip summarises what was taken.
    await expect(page.getByRole("group", { name: ko.supplements.panelLabel })).toHaveCount(0);
    await expect(page.getByRole("button", { name: ko.supplements.takenSummary(ko.supplements.magnesium) })).toBeVisible();
  });

  test("note bar: stored 1 + '저녁 한약도 먹음' → 2 via the mock provider, parsed chips appear and persist", async ({ page }) => {
    const today = seoulToday();
    await gotoSettled(page, "/");
    const put = waitForLogPut(page, today);
    await hanYakGroup(page).getByRole("radio", { name: ko.checkIn.hanYakOne, exact: true }).click();
    await put;

    await page.getByRole("textbox", { name: ko.note.label }).fill("저녁 한약도 먹음");
    const parsed = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/parse-note");
    await page.getByRole("button", { name: ko.note.submit }).click();
    const res = await parsed;
    const body = (await res.json()) as { status: string; log: { hanYakDoses: number } };
    expect(body.status).toBe("parsed");
    expect(body.log.hanYakDoses).toBe(2);
    expect(res.request().postDataJSON()).toMatchObject({ logDate: today, rawNote: "저녁 한약도 먹음" });

    await expect(page.getByRole("heading", { name: ko.note.parsedHeading })).toBeVisible();
    const chips = page.getByRole("group", { name: ko.note.parsedHeading });
    await expect(chips.getByRole("button", { name: ko.parsed.hanYak(2) })).toBeVisible();
    await expect(hanYakGroup(page).getByRole("radio", { name: ko.checkIn.hanYakTwo, exact: true })).toBeChecked();

    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(hanYakGroup(page).getByRole("radio", { name: ko.checkIn.hanYakTwo, exact: true })).toBeChecked();
    await expect(page.getByRole("listitem").filter({ hasText: "저녁 한약도 먹음" })).toBeVisible();
    expect((await getToday(page, today)).log?.rawNote).toContain("저녁 한약도 먹음");
  });

  test("parse failure shows the calm fallback text (KO) and keeps the note", async ({ page }) => {
    const today = seoulToday();
    await gotoSettled(page, "/");
    // The real server persists the note; the response is rewritten to the provider-failure shape.
    await page.route("**/api/parse-note", async (route) => {
      const real = await route.fetch();
      const body = (await real.json()) as Record<string, unknown>;
      await route.fulfill({
        response: real,
        json: { ...body, status: "fallback", parsed: null, appliedFields: [], message: "Note saved — tap tags manually if you'd like" },
      });
    });
    await page.getByRole("textbox", { name: ko.note.label }).fill("오늘 그냥 메모");
    await page.getByRole("button", { name: ko.note.submit }).click();
    await expect(page.getByText(ko.note.fallback)).toBeVisible();
    expect(await findRedColors(page)).toEqual([]);
    expect((await getToday(page, today)).log?.rawNote).toContain("오늘 그냥 메모");
  });

  test("Yesterday/Today switcher moves the date, the Day number and the write target", async ({ page }) => {
    const today = seoulToday();
    const yesterday = addDays(today, -1);
    await gotoSettled(page, "/");
    await expect(mainHeading(page)).toContainText("Day 60");
    const nav = page.getByRole("group", { name: ko.today.dateNavLabel });
    await expect(nav.getByText(new RegExp(`^${ko.today.todayLabel} · `))).toBeVisible();

    await nav.getByRole("button", { name: ko.today.yesterdayLabel, exact: true }).click();
    await expect(mainHeading(page)).toContainText("Day 59");
    await expect(nav.getByText(new RegExp(`^${ko.today.yesterdayLabel} · `))).toBeVisible();
    const backToToday = nav.getByRole("button", { name: ko.today.todayLabel, exact: true });
    await expect(backToToday).toBeVisible();

    const put = waitForLogPut(page, yesterday);
    await page.getByRole("main").getByRole("radiogroup", { name: ko.checkIn.energyLabel }).getByRole("radio", { name: ko.checkIn.energyLow }).click();
    await put;
    expect((await getToday(page, yesterday)).log?.energyLevel).toBe(1);
    expect((await getToday(page, today)).log?.energyLevel ?? null).toBeNull();

    await backToToday.click();
    await expect(mainHeading(page)).toContainText("Day 60");
    await expect(nav.getByText(new RegExp(`^${ko.today.todayLabel} · `))).toBeVisible();
  });
});
