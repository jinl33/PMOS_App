"use client";

import { useCallback, useRef, useState } from "react";

export type ToastKind = "saved" | "error";
type ToastState = { kind: ToastKind; seq: number } | null;

/** Transient "Saved" / calm error notice; errors linger a little longer. */
export function useToast() {
  const [toast, setToast] = useState<ToastState>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const seqRef = useRef(0);

  const show = useCallback((kind: ToastKind) => {
    window.clearTimeout(timerRef.current);
    seqRef.current += 1;
    setToast({ kind, seq: seqRef.current });
    timerRef.current = window.setTimeout(() => setToast(null), kind === "error" ? 4000 : 1600);
  }, []);

  return { toast, show };
}

/**
 * Live region for save feedback. Always mounted (empty when idle) so screen
 * readers announce it reliably. `floating` pins it above the bottom nav.
 */
export function StatusToast({
  toast,
  savedText,
  errorText,
  floating = true,
}: {
  toast: ToastState;
  savedText: string;
  errorText: string;
  floating?: boolean;
}) {
  const pill = toast
    ? `rounded-full px-4 py-2 text-sm font-medium ${
        toast.kind === "saved"
          ? "bg-charcoal/90 text-white shadow-sm"
          : "border border-terracotta/50 bg-terracotta-soft text-charcoal"
      }`
    : "sr-only";
  const text = toast ? (toast.kind === "saved" ? savedText : errorText) : "";

  if (!floating) {
    return (
      <p role="status" className={toast ? `${pill} self-start` : "sr-only"}>
        {text}
      </p>
    );
  }
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--spacing-nav)+env(safe-area-inset-bottom)+0.75rem)] z-40 flex justify-center px-6 print:hidden">
      <p role="status" className={pill}>
        {text}
      </p>
    </div>
  );
}
