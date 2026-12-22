/*
 * PMOS Tracker service worker (SPEC §7 PWA).
 *
 * - Caches ONLY hashed build assets under /_next/static/ (cache-first).
 * - Everything else is network-only and never stored: navigations and other
 *   HTML (authenticated pages), /api/*, the manifest, icons, this file.
 * - Push: one gentle evening reminder; a click opens the app at "/".
 *
 * Registered by components/ServiceWorkerRegistrar.tsx in production builds
 * only; development unregisters it, so it never controls `next dev`.
 */
const CACHE_PREFIX = "pmos-static-";
const CACHE_NAME = `${CACHE_PREFIX}v1`;
const MAX_ENTRIES = 300;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

function isBuildAsset(request) {
  if (request.method !== "GET" || request.mode === "navigate") return false;
  const url = new URL(request.url);
  return url.origin === self.location.origin && url.pathname.startsWith("/_next/static/") && url.search === "";
}

async function trim(cache) {
  const keys = await cache.keys();
  const extra = keys.length - MAX_ENTRIES;
  for (let i = 0; i < extra; i += 1) await cache.delete(keys[i]);
}

self.addEventListener("fetch", (event) => {
  // No respondWith: the browser handles the request over the network as usual.
  if (!isBuildAsset(event.request)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(event.request);
      if (hit) return hit;
      const response = await fetch(event.request);
      if (response.ok && response.type === "basic") {
        event.waitUntil(cache.put(event.request, response.clone()).then(() => trim(cache)));
      }
      return response;
    })(),
  );
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  // Wording comes from the server (lib/i18n); the app name is the only fallback.
  const title = typeof data.title === "string" && data.title ? data.title : "PMOS Tracker";
  const options = {
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: "pmos-evening-checkin",
  };
  if (typeof data.body === "string" && data.body) options.body = data.body;
  if (data.lang === "ko" || data.lang === "en") options.lang = data.lang;
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).origin === self.location.origin && "focus" in client) return client.focus();
      }
      return self.clients.openWindow("/");
    })(),
  );
});
