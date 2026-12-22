/**
 * Shared Playwright fixtures and black-box helpers for the M4 E2E suite.
 *
 * - `test` logs in once per worker through the real /login UI and reuses that
 *   storage state, so every test starts authenticated in a fresh context.
 * - API helpers go through the browser context's cookie jar and send a
 *   same-origin `Origin` header, like the app's own fetches.
 */
import fs from "node:fs";
import path from "node:path";
import { expect, request as pwRequest, test as base, type APIResponse, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { strings, type Locale } from "../../lib/i18n/strings";
import { clearE2eData, seedE2e, type SeedScenario } from "./db";
import { BASE_URL, E2E_PASSCODE, E2E_SHORTCUT_TOKEN } from "./env";

export { expect, strings };
export type { Locale };

/* ------------------------------------------------------------------ dates */

/** Calendar date in Asia/Seoul (the app's APP_TIMEZONE and the browser timezoneId). */
export function seoulToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/* ------------------------------------------------------------------ login */

export async function loginViaUi(page: Page, passcode: string = E2E_PASSCODE, locale: Locale = "ko"): Promise<void> {
  const t = strings[locale].login;
  const input = page.getByLabel(t.passcodeLabel);
  const submit = page.getByRole("button", { name: t.submit });
  // A fill before hydration can be dropped by the controlled input; retry until the button enables.
  await expect(async () => {
    await input.fill(passcode);
    await expect(submit).toBeEnabled({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await submit.click();
}

/* ------------------------------------------------------------- test object */

type WorkerFixtures = { workerStorageState: string };

export const test = base.extend<object, WorkerFixtures>({
  storageState: ({ workerStorageState }, provide) => provide(workerStorageState),
  workerStorageState: [
    async ({ browser }, provide, workerInfo) => {
      const dir = path.join(workerInfo.project.outputDir, ".auth");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `worker-${workerInfo.parallelIndex}.json`);
      const context = await browser.newContext({ baseURL: BASE_URL, storageState: undefined });
      const page = await context.newPage();
      await page.goto("/login");
      await loginViaUi(page);
      await page.waitForURL((u) => u.pathname === "/");
      await context.storageState({ path: file });
      await context.close();
      await provide(file);
    },
    { scope: "worker" },
  ],
});

/** Use in a describe block to start without any session. */
export const NO_SESSION = { cookies: [], origins: [] };

/* -------------------------------------------------------------- DB states */

export function reseed(scenario: SeedScenario = "transition-60"): void {
  seedE2e(scenario);
}

export async function clearAllData(): Promise<void> {
  await clearE2eData();
}

/* ---------------------------------------------------------------- language */

export async function setLanguageCookie(context: BrowserContext, locale: Locale): Promise<void> {
  await context.addCookies([{ name: "pmos_lang", value: locale, url: BASE_URL }]);
}

/* -------------------------------------------------------------------- API */

export async function api(
  page: Page,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  urlPath: string,
  data?: unknown,
): Promise<APIResponse> {
  return page.request.fetch(urlPath, {
    method,
    data: data === undefined ? undefined : data,
    headers: { Origin: BASE_URL },
  });
}

export async function apiJson<T = Record<string, unknown>>(
  page: Page,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  urlPath: string,
  data?: unknown,
): Promise<T> {
  const res = await api(page, method, urlPath, data);
  expect(res.status(), `${method} ${urlPath} -> ${res.status()} ${await res.text()}`).toBeLessThan(300);
  return (await res.json()) as T;
}

export type TodayDto = {
  date: string;
  log: null | {
    logDate: string;
    hanYakDoses: number | null;
    cycleSignal: string;
    energyLevel: number | null;
    bodySignals: Record<string, unknown>;
    supplementsTaken: string[];
    rawNote: string | null;
  };
  activeRegimens: Array<{ id: string; label: string }>;
  amenorrheaState: {
    today: string;
    anchorType: string | null;
    anchorDate: string | null;
    daysWithoutNaturalBleed: number | null;
    guardrailLevel: "none" | "soft_info" | "obgyn_check_nudge";
    countSuppressedReason: string | null;
  };
  headerRegimenLabel: string | null;
};

export type RegimenDto = {
  id: string;
  type: string;
  label: string;
  clinicName: string | null;
  focusTags: string[];
  startedAt: string;
  endedAt: string | null;
  isBaselinePillStop: boolean;
  notes: string | null;
};

export async function getToday(page: Page, date: string = seoulToday()): Promise<TodayDto> {
  return apiJson<TodayDto>(page, "GET", `/api/today?date=${date}`);
}

export async function getRegimens(page: Page): Promise<RegimenDto[]> {
  return (await apiJson<{ regimens: RegimenDto[] }>(page, "GET", "/api/regimens")).regimens;
}

/** A standalone request context with no cookies (bearer / unauthenticated API calls). */
export async function bareRequest() {
  return pwRequest.newContext({ baseURL: BASE_URL, storageState: NO_SESSION });
}

export const BEARER = { Authorization: `Bearer ${E2E_SHORTCUT_TOKEN}` };

/* ----------------------------------------------------------- page helpers */

/** Navigate and wait until the client has hydrated and settled. */
export async function gotoSettled(page: Page, url: string) {
  const res = await page.goto(url);
  await page.waitForLoadState("networkidle");
  return res;
}

export function waitForLogPut(page: Page, date: string) {
  return page.waitForResponse(
    (r) => r.request().method() === "PUT" && new URL(r.url()).pathname === `/api/logs/${date}`,
  );
}

export function mainHeading(page: Page): Locator {
  return page.getByRole("main").getByRole("heading", { level: 1 });
}

/* ------------------------------------------------------- visual scanning */

export type ColorFinding = { selector: string; text: string; prop: string; value: string; rgba: number[] };

/**
 * Scan computed color / background-color / border colors (and SVG fill/stroke)
 * of every visible element. A colour is "red-dominant" when, after converting
 * any CSS colour syntax to sRGB through a canvas, it is visibly opaque
 * (alpha >= 0.1), clearly red-led (R exceeds max(G,B) by >= 40 and saturation
 * >= 0.25) and its hue is below 18 deg or above 330 deg. Terracotta #C78A5B
 * (hue ~26 deg) and its tints/shades (hue 18-34 deg) are therefore allowed.
 */
export async function findRedColors(page: Page): Promise<ColorFinding[]> {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const cache = new Map<string, number[]>();
    const toRgba = (css: string): number[] => {
      const hit = cache.get(css);
      if (hit) return hit;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0,0,0,0)";
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      const v = [d[0], d[1], d[2], d[3] / 255];
      cache.set(css, v);
      return v;
    };
    const isRed = ([r, g, b, a]: number[]) => {
      if (a < 0.1) return false;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      if (r !== max || r - Math.max(g, b) < 40) return false;
      const l = (max + min) / 2 / 255;
      const s = max === min ? 0 : (max - min) / 255 / (1 - Math.abs(2 * l - 1));
      if (s < 0.25) return false;
      let h = 0;
      const delta = max - min;
      if (max === r) h = ((g - b) / delta) % 6;
      else if (max === g) h = (b - r) / delta + 2;
      else h = (r - g) / delta + 4;
      h = (h * 60 + 360) % 360;
      return h < 18 || h > 330;
    };
    const describe = (el: Element) => {
      const id = el.id ? `#${el.id}` : "";
      const cls = typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 3).join(".")}` : "";
      return `${el.tagName.toLowerCase()}${id}${cls}`;
    };
    const out: { selector: string; text: string; prop: string; value: string; rgba: number[] }[] = [];
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) continue;
      const checks: [string, string][] = [
        ["color", cs.color],
        ["background-color", cs.backgroundColor],
      ];
      for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
        if (parseFloat(cs[`border${side}Width`]) > 0 && cs[`border${side}Style`] !== "none") {
          checks.push([`border-${side.toLowerCase()}-color`, cs[`border${side}Color`]]);
        }
      }
      if (el instanceof SVGElement) {
        if (cs.fill && cs.fill !== "none" && !cs.fill.startsWith("url(")) checks.push(["fill", cs.fill]);
        if (cs.stroke && cs.stroke !== "none" && !cs.stroke.startsWith("url(")) checks.push(["stroke", cs.stroke]);
      }
      for (const [prop, value] of checks) {
        const rgba = toRgba(value);
        if (isRed(rgba)) {
          out.push({ selector: describe(el), text: (el.textContent ?? "").trim().slice(0, 60), prop, value, rgba });
        }
      }
    }
    return out;
  });
}

/* ------------------------------------------------------------ tap targets */

export type TapOffender = { name: string; tag: string; role: string | null; width: number; height: number };

/**
 * Every visible interactive element must be >= 48x48 CSS px (0.5px tolerance for
 * subpixel layout). A visually hidden native input (<= 2px, e.g. sr-only radio or
 * checkbox) is judged by its <label>, because the label is what the finger hits.
 * Elements inside the visible viewport-independent document are all measured
 * (getBoundingClientRect does not depend on scroll position).
 */
export async function findSmallTapTargets(page: Page, scope: string = "body"): Promise<TapOffender[]> {
  return page.evaluate((scopeSel) => {
    const root = document.querySelector(scopeSel) ?? document.body;
    const selector = [
      "button",
      "a[href]",
      "input:not([type=hidden])",
      "select",
      "textarea",
      "summary",
      "[role=radio]",
      "[role=switch]",
      "[role=checkbox]",
      "[role=tab]",
      "[role=slider]",
      "[role=button]",
      "[role=link]",
    ].join(",");
    const isShown = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return false;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
      }
      if ((el as HTMLElement).closest("[inert], [aria-hidden=true]")) return false;
      return true;
    };
    const nameOf = (el: Element): string => {
      const aria = el.getAttribute("aria-label");
      if (aria) return aria;
      const labelledBy = el.getAttribute("aria-labelledby");
      if (labelledBy) {
        const t = labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
          .join(" ")
          .trim();
        if (t) return t;
      }
      const labels = (el as HTMLInputElement).labels;
      if (labels && labels.length) return (labels[0].textContent ?? "").trim();
      const text = (el.textContent ?? "").trim().replace(/\s+/g, " ");
      if (text) return text.slice(0, 80);
      return el.getAttribute("placeholder") ?? el.getAttribute("title") ?? el.getAttribute("name") ?? el.tagName.toLowerCase();
    };
    const out: { name: string; tag: string; role: string | null; width: number; height: number }[] = [];
    const seen = new Set<Element>();
    for (const el of Array.from(root.querySelectorAll(selector))) {
      if (seen.has(el) || !isShown(el)) continue;
      seen.add(el);
      let target: Element = el;
      let r = el.getBoundingClientRect();
      const isTinyNativeInput = el instanceof HTMLInputElement && r.width <= 2 && r.height <= 2;
      if (isTinyNativeInput) {
        const label = (el as HTMLInputElement).labels?.[0] ?? el.closest("label");
        if (label) {
          target = label;
          r = label.getBoundingClientRect();
        }
      }
      if (r.width < 47.5 || r.height < 47.5) {
        out.push({
          name: nameOf(el),
          tag: target === el ? el.tagName.toLowerCase() : `${el.tagName.toLowerCase()} (via label)`,
          role: el.getAttribute("role"),
          width: Math.round(r.width * 10) / 10,
          height: Math.round(r.height * 10) / 10,
        });
      }
    }
    return out;
  }, scope);
}

/* ------------------------------------------------------------ text scans */

/** Visible text of the page (innerText skips display:none / visibility:hidden content). */
export async function visibleText(page: Page): Promise<string> {
  return page.evaluate(() => document.body.innerText);
}

export const GUILT_PATTERNS: RegExp[] = [
  /\blate\b/i,
  /\bstreaks?\b/i,
  /\bmissed\b/i,
  /\boverdue\b/i,
  /\bbehind\b/i,
  /pregnan/i,
  /임신/,
  /늦/,
  /연속/,
  /놓치/,
];
