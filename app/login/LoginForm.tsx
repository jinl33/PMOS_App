"use client";

import { useState, type FormEvent } from "react";
import { safeNextPath } from "@/lib/auth/redirect";
import { strings, DEFAULT_LOCALE } from "@/lib/i18n/strings";

/** Minimal Milestone 1 passcode form. Frontend restyles in Milestone 4. */
export default function LoginForm() {
  const t = strings[DEFAULT_LOCALE].login;
  const [passcode, setPasscode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
        setError(t.invalid);
        setPasscode("");
        return;
      }
      // Open-redirect guard: same-origin paths only (AGENTS.md UI rules).
      const next = new URLSearchParams(window.location.search).get("next");
      window.location.assign(safeNextPath(next, window.location.origin));
    } catch {
      setError(t.networkError);
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex w-full max-w-xs flex-col gap-4">
      <label htmlFor="passcode" className="text-sm text-[#68706C]">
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
        className="min-h-12 rounded-xl border border-[#E8E4DC] bg-white px-4 text-lg text-[#242826]"
      />
      <button
        type="submit"
        disabled={pending || passcode.length === 0}
        className="min-h-12 rounded-xl bg-[#557163] px-4 text-white disabled:opacity-60"
      >
        {pending ? t.submitting : t.submit}
      </button>
      {error ? (
        <p role="alert" className="text-sm text-[#C78A5B]">
          {error}
        </p>
      ) : null}
    </form>
  );
}
