/**
 * §8 KR/EN completeness across every screen state:
 * - EN: no Hangul in UI chrome except the intentional proper nouns 한약 / 한의원,
 *   the SPEC chip text 수족냉증, the language's own name 한국어, the bilingual
 *   clinical gloss "(아랫배 냉감)" that follows its English term in the 한의원
 *   brief (SPEC §5.3), and user data;
 * - KO: no stray English words except brand/units (PMOS, Day, JSON, PDF, AI) and
 *   the language's own name "English", plus user data;
 * - html[lang] matches the UI language after hydration.
 */
import { expect, test, visibleText } from "./fixtures";
import { collectUserData, stripAll, tour } from "./tour";

const EN_ALLOWED_HANGUL = ["(아랫배 냉감)", "한의원", "한약", "수족냉증", "한국어"];
const KO_ALLOWED_LATIN = new Set(["PMOS", "Day", "JSON", "PDF", "AI", "English"]);

for (const locale of ["ko", "en"] as const) {
  test(`UI copy is complete in ${locale.toUpperCase()} and html[lang] matches`, async ({ browser, page }) => {
    test.setTimeout(300_000);
    const stray: string[] = [];
    const langMismatch: string[] = [];
    await tour(browser, page, locale, async (state, p) => {
      const lang = await p.locator("html").getAttribute("lang");
      if (lang !== locale) langMismatch.push(`${state}: html[lang]="${lang}"`);
      const userData = await collectUserData(page);
      const text = stripAll(await visibleText(p), userData);
      if (locale === "en") {
        const rest = stripAll(text, EN_ALLOWED_HANGUL);
        const hits = [...new Set(rest.match(/[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF][\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF\s]*/g) ?? [])];
        for (const h of hits) stray.push(`${state}: "${h.trim()}"`);
      } else {
        const hits = [...new Set(text.match(/[A-Za-z]{2,}/g) ?? [])].filter((w) => !KO_ALLOWED_LATIN.has(w));
        for (const h of hits) stray.push(`${state}: "${h}"`);
      }
    });
    expect.soft([...new Set(stray)], `untranslated text in ${locale.toUpperCase()} mode`).toEqual([]);
    expect.soft(langMismatch, "html[lang] after hydration").toEqual([]);
  });
}
