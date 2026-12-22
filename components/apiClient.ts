/**
 * Same-origin JSON fetch for Client Components. Cookie auth rides along
 * automatically, and the browser's Origin header satisfies the CSRF check.
 * Responses are zod-validated before use.
 */
import { useRouter } from "next/navigation";
import { useCallback } from "react";
import type { z } from "zod";
import { ApiErrorSchema, type ApiErrorCode } from "@/lib/domain/types";

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode | "network" | "invalid_response",
    /** The server's ApiError message, when there was one. */
    readonly serverMessage: string | null = null,
  ) {
    super(`API request failed (${status} ${code})`);
    this.name = "ApiRequestError";
  }
}

export async function apiJson<S extends z.ZodType>(
  url: string,
  schema: S,
  init?: { method?: "GET" | "POST" | "PUT" | "PATCH"; body?: unknown; signal?: AbortSignal },
): Promise<z.infer<S>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init?.method ?? "GET",
      headers: init?.body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json", Accept: "application/json" },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      cache: "no-store",
      credentials: "same-origin",
      signal: init?.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiRequestError(0, "network");
  }

  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const parsed = ApiErrorSchema.safeParse(json);
    throw parsed.success
      ? new ApiRequestError(res.status, parsed.data.error.code, parsed.data.error.message)
      : new ApiRequestError(res.status, "internal_error");
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new ApiRequestError(res.status, "invalid_response");
  return parsed.data;
}

/** Session expired mid-use: /login, then back to the current screen. */
export function useLoginRedirect(): () => void {
  const router = useRouter();
  return useCallback(() => {
    const next = `${window.location.pathname}${window.location.search}`;
    router.replace(`/login?next=${encodeURIComponent(next)}`);
  }, [router]);
}

export function isUnauthorized(err: unknown): boolean {
  return err instanceof ApiRequestError && err.status === 401;
}
