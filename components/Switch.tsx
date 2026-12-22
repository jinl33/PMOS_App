"use client";

/**
 * On/off switch (role="switch") with a 48px+ tap area. The knob is pinned with
 * `left-0`: the button's centered text alignment would otherwise move the
 * absolutely positioned knob's static position to the middle of the track.
 */
export default function Switch({
  checked,
  labelledBy,
  onToggle,
}: {
  checked: boolean;
  labelledBy: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      onClick={onToggle}
      className="inline-flex min-h-12 min-w-14 shrink-0 items-center justify-center"
    >
      <span className={`relative h-7 w-12 rounded-full ${checked ? "bg-sage" : "bg-card-border"}`}>
        <span
          className={`absolute top-1 left-0 size-5 rounded-full bg-white shadow ${checked ? "translate-x-6" : "translate-x-1"}`}
        />
      </span>
    </button>
  );
}
