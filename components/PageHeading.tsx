import type { ReactNode } from "react";

/** Calm page title row used at the top of each tab. */
export default function PageHeading({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <header className="flex min-h-16 items-center justify-between gap-3 pt-4 pb-2">
      <h1 className="text-[1.4rem] font-semibold text-charcoal">{children}</h1>
      {action ? <div className="shrink-0">{action}</div> : null}
    </header>
  );
}
