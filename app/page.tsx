import { strings, DEFAULT_LOCALE } from "@/lib/i18n/strings";

/** Placeholder until Milestone 4 (Today check-in screen). */
export default function HomePage() {
  return (
    <main className="flex min-h-dvh items-center justify-center px-6 text-[#68706C]">
      <p>{strings[DEFAULT_LOCALE].home.placeholder}</p>
    </main>
  );
}
