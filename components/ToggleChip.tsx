"use client";

import type { ReactNode } from "react";

/** Multi-select chip: a toggle button (aria-pressed), at least 48px tall. */
export default function ToggleChip({
  pressed,
  onToggle,
  disabled = false,
  children,
}: {
  pressed: boolean;
  onToggle: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onToggle}
      className={`inline-flex min-h-12 min-w-12 items-center gap-1.5 rounded-full border px-4 py-2 text-[0.95rem] leading-tight font-medium transition-colors disabled:opacity-60 ${
        pressed ? "border-sage bg-sage-soft text-sage-deep" : "border-card-border bg-alabaster text-charcoal hover:border-sage/50"
      }`}
    >
      {pressed ? (
        <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 8.5 6.5 12 13 4.5" />
        </svg>
      ) : null}
      <span>{children}</span>
    </button>
  );
}
