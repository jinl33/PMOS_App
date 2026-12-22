"use client";

import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { OkResponseSchema, PushSubscribeRequestSchema } from "@/lib/domain/types";
import { apiJson, ApiRequestError, isUnauthorized, useLoginRedirect } from "../apiClient";
import { formatHour } from "../format";
import { useLocale, useStrings } from "../LocaleProvider";

/** Inlined at build time. Empty (the default) hides the whole card. */
const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";
/** The service worker is registered in production builds only (see ServiceWorkerRegistrar). */
const PUSH_ENABLED = VAPID_PUBLIC_KEY !== "" && process.env.NODE_ENV === "production";
const DEFAULT_HOUR = 21;
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

type PushStatus = "idle" | "working" | "on" | "denied" | "serviceUnsupported" | "error";

const noSubscribe = () => () => {};
const detectSupport = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function pushRegistration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration("/");
  if (!existing) await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  return navigator.serviceWorker.ready;
}

/**
 * Optional evening reminder (Web Push). Shown only when a VAPID public key is
 * configured in a production build. There is no unsubscribe in V1, so once on
 * it shows the subscribed state only.
 */
export default function PushCard() {
  if (!PUSH_ENABLED) return null;
  return <PushCardInner />;
}

function PushCardInner() {
  const t = useStrings();
  const { locale } = useLocale();
  const headingId = useId();
  const hourId = useId();
  const redirectToLogin = useLoginRedirect();
  const supported = useSyncExternalStore(noSubscribe, detectSupport, () => null);
  const [status, setStatus] = useState<PushStatus>("idle");
  const [hour, setHour] = useState(DEFAULT_HOUR);
  const [savedHour, setSavedHour] = useState<number | null>(null);

  useEffect(() => {
    if (!supported) return;
    navigator.serviceWorker
      .getRegistration("/")
      .then((registration) => registration?.pushManager.getSubscription())
      .then((subscription) => {
        if (subscription) setStatus("on");
      })
      .catch(() => {});
  }, [supported]);

  async function enable() {
    if (status === "working") return;
    setStatus("working");
    let subscription: PushSubscription | null = null;
    try {
      if ((await Notification.requestPermission()) !== "granted") return setStatus("denied");
      const registration = await pushRegistration();
      subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
        }));
      const json = subscription.toJSON();
      const body = PushSubscribeRequestSchema.safeParse({
        subscription: { endpoint: json.endpoint, keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth } },
        reminderHour: hour,
      });
      if (!body.success) {
        await subscription.unsubscribe();
        return setStatus("serviceUnsupported");
      }
      await apiJson("/api/push/subscribe", OkResponseSchema, { method: "POST", body: body.data });
      setSavedHour(hour);
      setStatus("on");
    } catch (err) {
      if (isUnauthorized(err)) return redirectToLogin();
      if (err instanceof ApiRequestError && err.status === 400) {
        // The server only accepts Apple, FCM and Mozilla push services.
        await subscription?.unsubscribe().catch(() => false);
        return setStatus("serviceUnsupported");
      }
      setStatus("error");
    }
  }

  const s = t.settings;
  const on = status === "on";
  const message =
    supported === false
      ? s.pushUnsupported
      : on
        ? savedHour !== null
          ? s.pushOnAt(formatHour(savedHour, locale))
          : s.pushOn
        : status === "denied"
          ? s.pushDenied
          : status === "serviceUnsupported"
            ? s.pushServiceUnsupported
            : status === "error"
              ? s.pushError
              : "";
  const warn = status === "denied" || status === "serviceUnsupported" || status === "error";

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 rounded-2xl border border-card-border bg-card p-5">
      <h2 id={headingId} className="text-lg font-semibold">
        {s.pushHeading}
      </h2>
      <p className="text-sm text-stone">{s.pushHint}</p>

      {supported && !on ? (
        <>
          <div className="flex flex-col gap-2">
            <label htmlFor={hourId} className="text-sm font-semibold">
              {s.pushHourLabel}
            </label>
            <select
              id={hourId}
              value={hour}
              onChange={(e) => setHour(Number(e.target.value))}
              disabled={status === "working"}
              className="min-h-12 w-full rounded-xl border border-card-border bg-alabaster px-3 text-base outline-none focus:border-sage"
            >
              {HOURS.map((value) => (
                <option key={value} value={value}>
                  {formatHour(value, locale)}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={enable}
            disabled={status === "working"}
            className="min-h-12 rounded-xl bg-sage px-4 font-medium text-white hover:bg-sage-deep disabled:opacity-50"
          >
            {status === "working" ? s.pushEnabling : s.pushEnable}
          </button>
        </>
      ) : null}

      <p
        role="status"
        className={
          message
            ? warn
              ? "rounded-xl border border-terracotta/40 bg-terracotta-soft px-3 py-2 text-sm text-charcoal"
              : "text-sm text-charcoal"
            : "sr-only"
        }
      >
        {message}
      </p>
    </section>
  );
}
