/**
 * §9 PWA: manifest fields + icons, sw.js served, and the service worker never
 * caches API responses or HTML / RSC page data (personal data stays off disk).
 */
import {
  NO_SESSION,
  bareRequest,
  expect,
  gotoSettled,
  seoulToday,
  test,
} from "./fixtures";

type ManifestIcon = { src: string; sizes: string; type?: string; purpose?: string };

function pngSize(buf: Buffer): { width: number; height: number } {
  expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test.describe("PWA assets (no session needed)", () => {
  test.use({ storageState: NO_SESSION });

  test("manifest: standalone, start_url '/', palette colours, 192 + 512 icons and a maskable icon that load", async ({ page }) => {
    const rq = await bareRequest();
    try {
      const res = await rq.get("/manifest.webmanifest", { maxRedirects: 0 });
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toMatch(/application\/manifest\+json|application\/json/);
      const m = (await res.json()) as {
        display: string;
        start_url: string;
        theme_color: string;
        background_color: string;
        icons: ManifestIcon[];
        name?: string;
      };
      expect(m.display).toBe("standalone");
      expect(m.start_url).toBe("/");
      expect(m.theme_color.toUpperCase()).toBe("#FAF9F6");
      expect(m.background_color.toUpperCase()).toBe("#FAF9F6");
      const sizes = m.icons.map((i) => i.sizes);
      expect(sizes).toContain("192x192");
      expect(sizes).toContain("512x512");
      expect(m.icons.some((i) => (i.purpose ?? "").split(/\s+/).includes("maskable"))).toBe(true);
      for (const icon of m.icons) {
        const img = await rq.get(icon.src, { maxRedirects: 0 });
        expect(img.status(), icon.src).toBe(200);
        expect(img.headers()["content-type"], icon.src).toMatch(/^image\/png/);
        const { width, height } = pngSize(await img.body());
        expect(`${width}x${height}`, icon.src).toBe(icon.sizes);
      }
    } finally {
      await rq.dispose();
    }
    // The document links the manifest.
    await gotoSettled(page, "/login");
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", /manifest\.webmanifest/);
  });

  test("/sw.js is served as JavaScript without a session", async () => {
    const rq = await bareRequest();
    try {
      const res = await rq.get("/sw.js", { maxRedirects: 0 });
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toMatch(/javascript/);
      expect((await res.text()).length).toBeGreaterThan(0);
    } finally {
      await rq.dispose();
    }
  });
});

test.describe("service worker caching", () => {
  test.use({ serviceWorkers: "allow" });

  test("after visiting the screens and calling /api/today, SW caches hold no /api/, HTML or RSC responses", async ({ page }) => {
    await gotoSettled(page, "/");
    const registered = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return "unsupported";
      const ready = navigator.serviceWorker.ready.then((r) => (r.active ? r.active.scriptURL : "no-active"));
      const timeout = new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 15_000));
      return Promise.race([ready, timeout]);
    });
    expect(registered, "the app registers /sw.js").toMatch(/\/sw\.js$/);

    // Reload so the page is controlled, then exercise pages, client navigation and the API.
    await page.reload();
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    for (const url of ["/timeline", "/briefs", "/settings", "/"]) await gotoSettled(page, url);
    await page.getByRole("navigation").getByRole("link").nth(1).click();
    await page.waitForLoadState("networkidle");
    await page.getByRole("navigation").getByRole("link").nth(0).click();
    await page.waitForLoadState("networkidle");
    const status = await page.evaluate(async (d) => (await fetch(`/api/today?date=${d}`)).status, seoulToday());
    expect(status).toBe(200);
    await page.waitForTimeout(1_000);

    const entries = await page.evaluate(async () => {
      const out: { cache: string; url: string; type: string }[] = [];
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const req of await cache.keys()) {
          const res = await cache.match(req);
          out.push({ cache: name, url: req.url, type: res?.headers.get("content-type") ?? "" });
        }
      }
      return out;
    });
    const bad = entries.filter((e) => {
      const u = new URL(e.url);
      return (
        u.pathname.startsWith("/api/") ||
        /text\/html/i.test(e.type) ||
        /text\/x-component/i.test(e.type) ||
        u.searchParams.has("_rsc") ||
        ["/", "/timeline", "/briefs", "/settings", "/login"].includes(u.pathname)
      );
    });
    expect(bad, `cached entries: ${JSON.stringify(entries.map((e) => `${e.url} [${e.type}]`))}`).toEqual([]);
  });
});
