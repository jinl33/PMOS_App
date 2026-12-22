/**
 * Shared fixtures for tests/api (no DB, no network): env stubs and NextRequest builders.
 */
import { NextRequest } from "next/server";
import { vi } from "vitest";

export const ORIGIN = "http://localhost:3000";
export const HOST = "localhost:3000";
export const USER = "00000000-0000-0000-0000-000000000001";
export const PASSCODE = "correct horse battery staple";
export const SESSION_SECRET = "f".repeat(64);
export const SHORTCUT_TOKEN = "k".repeat(64);

export function stubAuthEnv(): void {
  vi.stubEnv("SESSION_SECRET", SESSION_SECRET);
  vi.stubEnv("APP_PASSCODE", PASSCODE);
  vi.stubEnv("DEFAULT_USER_ID", USER);
  vi.stubEnv("SHORTCUT_API_TOKEN", SHORTCUT_TOKEN);
  vi.stubEnv("NODE_ENV", "test");
}

export interface RequestOptions {
  method?: string;
  cookie?: string;
  bearer?: string;
  contentType?: string | null;
  body?: string;
  headers?: Record<string, string>;
  /** Sends `Origin: ORIGIN` and `Host: HOST`, as a same-origin browser fetch would. */
  sameOrigin?: boolean;
}

export function makeRequest(path: string, opts: RequestOptions = {}): NextRequest {
  const headers = new Headers(opts.headers);
  if (opts.cookie !== undefined) headers.set("cookie", opts.cookie);
  if (opts.bearer !== undefined) headers.set("authorization", `Bearer ${opts.bearer}`);
  if (opts.contentType) headers.set("content-type", opts.contentType);
  if (opts.sameOrigin) {
    headers.set("origin", ORIGIN);
    headers.set("host", HOST);
  }
  return new NextRequest(`${ORIGIN}${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body,
  });
}

export function jsonRequest(path: string, body: unknown, opts: RequestOptions = {}): NextRequest {
  return makeRequest(path, {
    method: "POST",
    contentType: "application/json",
    body: JSON.stringify(body),
    ...opts,
  });
}

export const isPassThrough = (res: Response) => res.headers.get("x-middleware-next") === "1";
