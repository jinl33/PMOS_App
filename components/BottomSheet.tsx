"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { useStrings } from "./LocaleProvider";

/**
 * Bottom sheet on the native <dialog> (showModal): top layer, focus kept
 * inside, Esc closes, background inert. Tapping the dimmed backdrop closes too.
 * Children mount only while open, so forms start fresh each time.
 */
export default function BottomSheet({
  open,
  onClose,
  title,
  headerExtra,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  headerExtra?: ReactNode;
  children: ReactNode;
}) {
  const t = useStrings();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="mx-auto mt-auto mb-0 max-h-[88dvh] w-full max-w-md overflow-hidden rounded-t-3xl border border-card-border bg-alabaster p-0 text-charcoal shadow-xl backdrop:bg-charcoal/30 print:hidden"
    >
      {open ? (
        <div className="flex max-h-[88dvh] flex-col">
          <div className="flex items-center justify-between gap-2 border-b border-card-border bg-card px-5 pt-3 pb-2">
            <h2 id={titleId} className="text-lg font-semibold">
              {title}
            </h2>
            <div className="flex items-center gap-1">
              {headerExtra}
              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-12 min-w-12 items-center justify-center rounded-full text-stone hover:bg-mist hover:text-charcoal"
                aria-label={t.common.close}
              >
                <svg aria-hidden="true" viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            </div>
          </div>
          <div className="overflow-y-auto px-5 pt-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))]">{children}</div>
        </div>
      ) : null}
    </dialog>
  );
}
