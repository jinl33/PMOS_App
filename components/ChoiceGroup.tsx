"use client";

import { useRef, type KeyboardEvent } from "react";

export interface ChoiceOption<V extends string | number> {
  value: V;
  label: string;
}

/**
 * Single-choice tap control as an ARIA radiogroup (roving tabindex; arrow keys
 * move and select). Every option is at least 56px tall. A value outside the
 * options (e.g., a stored 3 pouches) simply leaves nothing checked.
 */
export default function ChoiceGroup<V extends string | number>({
  labelledBy,
  options,
  value,
  onSelect,
  disabled = false,
  columns = 3,
}: {
  labelledBy: string;
  options: ReadonlyArray<ChoiceOption<V>>;
  value: V | null;
  onSelect: (value: V) => void;
  disabled?: boolean;
  columns?: 2 | 3 | 4;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const checkedIndex = options.findIndex((option) => option.value === value);
  const focusIndex = checkedIndex >= 0 ? checkedIndex : 0;

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
    const start = checkedIndex >= 0 ? checkedIndex : step > 0 ? -1 : 0;
    const next = (start + step + options.length) % options.length;
    refs.current[next]?.focus();
    if (options[next].value !== value) onSelect(options[next].value);
  }

  const grid = columns === 2 ? "grid-cols-2" : columns === 4 ? "grid-cols-4" : "grid-cols-3";

  return (
    <div role="radiogroup" aria-labelledby={labelledBy} onKeyDown={onKeyDown} className={`grid ${grid} gap-2`}>
      {options.map((option, index) => {
        const checked = index === checkedIndex;
        return (
          <button
            key={String(option.value)}
            ref={(el) => {
              refs.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={index === focusIndex ? 0 : -1}
            disabled={disabled}
            onClick={() => {
              if (!checked) onSelect(option.value);
            }}
            className={`min-h-14 min-w-12 rounded-2xl border px-2 py-2 text-[0.95rem] leading-tight font-medium transition-colors disabled:opacity-60 ${
              checked
                ? "border-sage bg-sage text-white"
                : "border-card-border bg-alabaster text-charcoal hover:border-sage/50"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
