"use client";

import { useState, type FormEvent } from "react";
import { useStrings } from "@/components/LocaleProvider";
import { safeNextPath } from "@/lib/auth/redirect";

/** Passcode form. Post-login redirect goes through safeNextPath() only (AGENTS.md). */
export default function LoginForm() {
  const t = useStrings().login;
  const [passcode, setPasscode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"invalid" | "networkError" | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode }),
      });
      if (!res.ok) {
        setError(res.status === 401 || res.status === 400 ? "invalid" : "networkError");
        setPasscode("");
        return;
      }
      // Open-redirect guard: same-origin paths only (AGENTS.md UI rules).
      const next = new URLSearchParams(window.location.search).get("next");
      window.location.assign(safeNextPath(next, window.location.origin));
    } catch {
      setError("networkError");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <div className="flex flex-col gap-2">
        <label htmlFor="passcode" className="text-sm font-medium text-stone">
          {t.passcodeLabel}
        </label>
        <input
          id="passcode"
          name="passcode"
          type="password"
          autoComplete="current-password"
          required
          value={passcode}
          onChange={(e) => setPasscode(e.target.value)}
          aria-invalid={error === "invalid" ? true : undefined}
          aria-describedby={error ? "login-error" : undefined}
          className="min-h-14 rounded-2xl border border-card-border bg-alabaster px-4 text-lg text-charcoal outline-none focus:border-sage focus:bg-card"
        />
      </div>
      <button
        type="submit"
        disabled={pending || passcode.length === 0}
        className="min-h-14 rounded-2xl bg-sage px-4 text-base font-semibold text-white transition-colors hover:bg-sage-deep disabled:opacity-50"
      >
        {pending ? t.submitting : t.submit}
      </button>
      {error ? (
        <p
          id="login-error"
          role="alert"
          className="rounded-2xl border border-terracotta/40 bg-terracotta-soft px-4 py-3 text-sm text-charcoal"
        >
          {t[error]}
        </p>
      ) : null}
    </form>
  );
}
