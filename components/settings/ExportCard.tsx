"use client";

import { useId, useState } from "react";
import { ExportResponseSchema } from "@/lib/domain/types";
import { useLoginRedirect } from "../apiClient";
import { useStrings } from "../LocaleProvider";

const FILENAME_RE = /filename="(pmos-export-\d{4}-\d{2}-\d{2}\.json)"/;
const FALLBACK_FILENAME = "pmos-export.json";

type ExportState = "idle" | "loading" | "done" | "error";

/**
 * JSON export (GET /api/export). The response is checked against the export
 * schema, then saved byte-for-byte under the server's file name.
 */
export default function ExportCard() {
  const t = useStrings();
  const headingId = useId();
  const redirectToLogin = useLoginRedirect();
  const [state, setState] = useState<ExportState>("idle");

  async function download() {
    if (state === "loading") return;
    setState("loading");
    try {
      const res = await fetch("/api/export", {
        cache: "no-store",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (res.status === 401) return redirectToLogin();
      if (!res.ok) throw new Error(`export ${res.status}`);
      const text = await res.text();
      ExportResponseSchema.parse(JSON.parse(text));
      const filename = FILENAME_RE.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? FALLBACK_FILENAME;
      const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setState("done");
    } catch {
      setState("error");
    }
  }

  const message =
    state === "loading" ? t.settings.exporting : state === "done" ? t.settings.exportDone : state === "error" ? t.settings.exportError : "";

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 rounded-2xl border border-card-border bg-card p-5">
      <h2 id={headingId} className="text-lg font-semibold">
        {t.settings.exportHeading}
      </h2>
      <p className="text-sm text-stone">{t.settings.exportHint}</p>
      <button
        type="button"
        onClick={download}
        disabled={state === "loading"}
        className="min-h-12 rounded-xl border border-sage px-4 font-medium text-sage hover:bg-sage-soft disabled:opacity-50"
      >
        {t.settings.exportButton}
      </button>
      <p
        role="status"
        className={
          message
            ? state === "error"
              ? "rounded-xl border border-terracotta/40 bg-terracotta-soft px-3 py-2 text-sm text-charcoal"
              : "text-sm text-stone"
            : "sr-only"
        }
      >
        {message}
      </p>
    </section>
  );
}
