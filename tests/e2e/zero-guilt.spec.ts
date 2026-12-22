/**
 * §6 Zero-guilt across every screen state, KO and EN:
 * - no guilt/lateness/streak/pregnancy words in visible UI text (user-entered
 *   data such as notes and regimen labels is excluded);
 * - no red-dominant colour anywhere (terracotta #C78A5B and its tints allowed);
 * - no unchecked daily supplement list visible by default on Today.
 */
import { GUILT_PATTERNS, expect, findRedColors, strings, test, visibleText } from "./fixtures";
import { collectUserData, stripAll, tour } from "./tour";

for (const locale of ["ko", "en"] as const) {
  test(`zero-guilt copy, no red, supplements collapsed by default (${locale.toUpperCase()})`, async ({ browser, page }) => {
    test.setTimeout(300_000);
    const t = strings[locale];
    const words: string[] = [];
    const reds: string[] = [];
    const supplementLists: string[] = [];
    const freshTodayStates = new Set(["today (Day 92 banner)", "today (Day 80, no regimen)", "/ (no data at all)"]);

    await tour(browser, page, locale, async (state, p) => {
      const userData = await collectUserData(page);
      const text = stripAll(await visibleText(p), userData);
      for (const re of GUILT_PATTERNS) {
        const m = re.exec(text);
        if (m) words.push(`${state}: …${text.slice(Math.max(0, m.index - 30), m.index + 30).replace(/\s+/g, " ")}… (${re})`);
      }
      for (const r of await findRedColors(p)) {
        reds.push(`${state}: <${r.selector}> ${r.prop}=${r.value} rgba(${r.rgba.join(",")}) "${r.text}"`);
      }
      if (freshTodayStates.has(state)) {
        const boxes = await p.locator("input[type=checkbox]:visible, [role=checkbox]:visible").count();
        const names = [t.supplements.inositol, t.supplements.vitaminD, t.supplements.magnesium];
        let shown = 0;
        for (const n of names) shown += await p.getByRole("button", { name: n, exact: true }).count();
        const toggle = p.getByRole("button", { name: new RegExp(`^${t.supplements.toggle.replace("+", "\\+")}`) });
        const expanded = await toggle.first().getAttribute("aria-expanded");
        if (boxes || shown || expanded === "true") {
          supplementLists.push(`${state}: checkboxes=${boxes} supplementButtons=${shown} expanded=${expanded}`);
        }
      }
    });

    expect.soft(words, "guilt / lateness / streak / pregnancy wording").toEqual([]);
    expect.soft(reds, "red-dominant colours (terracotta is the only warning tint)").toEqual([]);
    expect.soft(supplementLists, "supplement list visible by default on Today").toEqual([]);
  });
}
