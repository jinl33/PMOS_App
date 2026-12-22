"use client";

import { useEffect } from "react";

/**
 * Registers /sw.js in production builds only. In development it removes any
 * registration left on this origin (e.g., by an earlier `next start` on the
 * same port), so a service worker never serves cached assets to `next dev`.
 */
export default function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    if (process.env.NODE_ENV !== "production") {
      navigator.serviceWorker
        .getRegistrations()
        .then((registrations) => Promise.all(registrations.map((registration) => registration.unregister())))
        .catch(() => {});
      return;
    }
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {});
  }, []);
  return null;
}
