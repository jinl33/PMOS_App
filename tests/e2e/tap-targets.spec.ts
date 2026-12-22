/**
 * §7 Tap targets: every visible interactive element on all screens (login, Today,
 * Timeline incl. day drawer + regimen sheet, Briefs incl. generated briefs,
 * Settings incl. edit sheet, 404) measures >= 48x48 CSS px via getBoundingClientRect.
 *
 * Visually hidden native inputs (<= 2px, e.g. an sr-only radio inside a label)
 * are measured by their <label>, because the label is what the finger taps.
 * A 0.5px tolerance absorbs subpixel layout rounding.
 */
import { expect, findSmallTapTargets, test } from "./fixtures";
import { tour } from "./tour";

for (const locale of ["ko", "en"] as const) {
  test(`every visible interactive element is at least 48x48 px (${locale.toUpperCase()})`, async ({ browser, page }) => {
    test.setTimeout(300_000);
    const offenders = new Map<string, string[]>();
    await tour(browser, page, locale, async (state, p) => {
      for (const o of await findSmallTapTargets(p)) {
        const key = `${o.tag}${o.role ? `[role=${o.role}]` : ""} "${o.name}" ${o.width}x${o.height}`;
        const states = offenders.get(key) ?? [];
        states.push(state);
        offenders.set(key, states);
      }
    });
    const report = [...offenders.entries()].map(([k, states]) => `${k} — in: ${[...new Set(states)].join(" | ")}`);
    expect(report, "interactive elements smaller than 48x48").toEqual([]);
  });
}
