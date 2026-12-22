"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { useStrings } from "./LocaleProvider";

type NavKey = "today" | "timeline" | "briefs" | "settings";

const ITEMS: ReadonlyArray<{ key: NavKey; href: "/" | "/timeline" | "/briefs" | "/settings"; icon: ReactNode }> = [
  {
    key: "today",
    href: "/",
    icon: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" />
      </>
    ),
  },
  {
    key: "timeline",
    href: "/timeline",
    icon: (
      <>
        <path d="M4 7h10M4 12h16M4 17h7" />
        <circle cx="18" cy="7" r="1.5" />
        <circle cx="15" cy="17" r="1.5" />
      </>
    ),
  },
  {
    key: "briefs",
    href: "/briefs",
    icon: (
      <>
        <path d="M7 3h7l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
        <path d="M14 3v4h4M9 12h6M9 16h6" />
      </>
    ),
  },
  {
    key: "settings",
    href: "/settings",
    icon: (
      <>
        <path d="M5 7h9M18 7h1M5 17h3M12 17h7" />
        <circle cx="16" cy="7" r="2" />
        <circle cx="10" cy="17" r="2" />
      </>
    ),
  },
];

function isActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

/** Thumb-reachable bottom navigation (SPEC §7): Today, Timeline, Briefs, Settings. */
export default function BottomNav() {
  const pathname = usePathname();
  const t = useStrings();

  return (
    <nav
      aria-label={t.nav.label}
      className="fixed inset-x-0 bottom-0 z-30 border-t border-card-border bg-card/95 pb-safe px-safe backdrop-blur print:hidden"
    >
      <ul className="mx-auto grid h-nav max-w-md grid-cols-4">
        {ITEMS.map((item) => {
          const active = isActive(pathname, item.href);
          return (
            <li key={item.key} className="flex">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-12 w-full flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors ${
                  active ? "text-sage" : "text-stone hover:text-charcoal"
                }`}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  width="24"
                  height="24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={active ? 2 : 1.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {item.icon}
                </svg>
                <span>{t.nav[item.key]}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
