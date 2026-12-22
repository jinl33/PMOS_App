"use client";

import LanguageToggle from "@/components/LanguageToggle";
import { useStrings } from "@/components/LocaleProvider";
import LoginForm from "./LoginForm";

export default function LoginView() {
  const t = useStrings();
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-safe pt-safe pb-safe">
      <div className="flex justify-end px-5 pt-4">
        <LanguageToggle compact />
      </div>
      <main className="flex flex-1 flex-col justify-center gap-8 px-6 pb-16">
        <header className="flex flex-col gap-3">
          <div aria-hidden="true" className="flex size-12 items-center justify-center rounded-2xl bg-sage-soft">
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="#557163" strokeWidth="1.8" strokeLinecap="round">
              <path d="M12 20c-4.5-2.2-7-5.6-7-9.2C5 7.6 7.2 5.5 9.8 5.5c1 0 1.7.3 2.2.8.5-.5 1.2-.8 2.2-.8 2.6 0 4.8 2.1 4.8 5.3 0 3.6-2.5 7-7 9.2z" />
            </svg>
          </div>
          <h1 className="text-[1.75rem] font-semibold text-charcoal">{t.appName}</h1>
          <p className="text-stone">{t.login.subtitle}</p>
        </header>
        <section
          aria-labelledby="login-title"
          className="flex flex-col gap-5 rounded-3xl border border-card-border bg-card p-6"
        >
          <h2 id="login-title" className="text-lg font-semibold">
            {t.login.title}
          </h2>
          <LoginForm />
        </section>
        <p className="text-center text-sm text-stone">{t.login.rememberHint}</p>
      </main>
    </div>
  );
}
