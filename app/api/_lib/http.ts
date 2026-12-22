/**
 * Shared Route Handler helpers: ApiError JSON, body parsing, error wrapping.
 *
 * Rules (AGENTS.md "API rules"):
 * - Every non-2xx body is `{ error: { code, message } }`.
 * - Never echo submitted values (a passcode could leak) or leak stack traces/SQL.
 */
import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";
import type { z } from "zod";
import type { ApiError, ApiErrorCode } from "@/lib/domain/types";

const NO_STORE = "no-store";
/** Request bodies above this are rejected before JSON parsing. */
export const MAX_JSON_BODY_BYTES = 64 * 1024;
const MAX_REPORTED_ISSUES = 10;

function withNoStore(init?: ResponseInit): ResponseInit {
  const headers = new Headers(init?.headers);
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", NO_STORE);
  return { ...init, headers };
}

export function jsonOk<T>(data: T, init?: ResponseInit): NextResponse<T> {
  return NextResponse.json(data, withNoStore(init));
}

export function jsonError(code: ApiErrorCode, message: string, status: number): NextResponse<ApiError> {
  return NextResponse.json({ error: { code, message } }, withNoStore({ status }));
}

/** HTTP status for each ApiError code. */
export const API_ERROR_STATUS: Readonly<Record<ApiErrorCode, number>> = {
  unauthorized: 401,
  forbidden: 403,
  validation_error: 400,
  not_found: 404,
  conflict: 409,
  not_implemented: 501,
  internal_error: 500,
};

/** ApiError JSON with the status that matches `code`. */
export function jsonErrorFor(code: ApiErrorCode, message: string): NextResponse<ApiError> {
  return jsonError(code, message, API_ERROR_STATUS[code]);
}

/** Logs the real error server-side and returns a generic 500. */
export function internalError(err: unknown, context = "api"): NextResponse<ApiError> {
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  console.error(`[${context}] unexpected error: ${detail}`);
  return jsonError("internal_error", "Something went wrong. Please try again.", 500);
}

/**
 * Wraps a Route Handler so any thrown error becomes a generic 500 ApiError.
 * Next.js control-flow errors (e.g., the prerender bail-out raised when a GET
 * handler reads request headers at build time) are rethrown untouched.
 * Usage: `export const POST = withApiErrors("auth/login", async (request) => { ... });`
 */
export function withApiErrors<Args extends unknown[]>(
  context: string,
  handler: (...args: Args) => Promise<Response>,
): (...args: Args) => Promise<Response> {
  return async (...args: Args) => {
    try {
      return await handler(...args);
    } catch (err) {
      unstable_rethrow(err);
      return internalError(err, context);
    }
  };
}

/** "path.to.field: message" lines from zod issues. Messages describe rules, never input values. */
export function summarizeZodIssues(issues: ReadonlyArray<z.core.$ZodIssue>): string {
  const lines = issues.slice(0, MAX_REPORTED_ISSUES).map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(body)";
    // zod names the offending keys; those are client input too, so report a count only.
    const message =
      issue.code === "unrecognized_keys" ? `${issue.keys.length} unrecognized key(s)` : issue.message.slice(0, 200);
    return `${path}: ${message}`;
  });
  if (issues.length > MAX_REPORTED_ISSUES) lines.push(`(+${issues.length - MAX_REPORTED_ISSUES} more)`);
  return lines.join("; ");
}

export type ParseResult<T> = { ok: true; data: T } | { ok: false; response: NextResponse<ApiError> };

/** True when the Content-Type media type is application/json (parameters such as charset allowed). */
export function isJsonContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  return contentType.split(";", 1)[0].trim().toLowerCase() === "application/json";
}

type CappedRead = { ok: true; text: string } | { ok: false; reason: "too_large" | "unreadable" };

/**
 * Reads the body as UTF-8, aborting as soon as more than `maxBytes` arrive.
 * Covers chunked bodies that carry no Content-Length.
 */
async function readBodyCapped(request: Request, maxBytes: number): Promise<CappedRead> {
  if (!request.body) return { ok: true, text: "" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, reason: "unreadable" };
  }
}

/**
 * Reads and validates a JSON body. Error responses never echo submitted values.
 * - Content-Type other than application/json → 415 (CSRF hardening: a
 *   cross-site text/plain or form post never parses).
 * - Content-Length over MAX_JSON_BODY_BYTES → 413 without reading the body;
 *   a body that grows past the cap while streaming → 413 as well.
 * - Unreadable / non-UTF-8 / invalid JSON / schema failure → 400.
 * All use ApiError code `validation_error`.
 */
export async function parseJsonBody<S extends z.ZodType>(
  request: Request,
  schema: S,
): Promise<ParseResult<z.output<S>>> {
  if (!isJsonContentType(request.headers.get("content-type"))) {
    return { ok: false, response: jsonError("validation_error", "Content-Type must be application/json", 415) };
  }

  const declaredLength = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_JSON_BODY_BYTES) {
    return { ok: false, response: jsonError("validation_error", "Request body is too large", 413) };
  }

  const body = await readBodyCapped(request, MAX_JSON_BODY_BYTES);
  if (!body.ok) {
    return {
      ok: false,
      response:
        body.reason === "too_large"
          ? jsonError("validation_error", "Request body is too large", 413)
          : jsonError("validation_error", "Request body must be valid JSON", 400),
    };
  }
  const text = body.text;

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, response: jsonError("validation_error", "Request body must be valid JSON", 400) };
  }

  const result = await schema.safeParseAsync(json);
  if (!result.success) {
    return {
      ok: false,
      response: jsonError("validation_error", `Invalid request: ${summarizeZodIssues(result.error.issues)}`, 400),
    };
  }
  return { ok: true, data: result.data };
}

/**
 * Validates already-extracted values (route params, or query values picked from
 * URLSearchParams) against a schema. Failure → 400 validation_error with the
 * zod issue summary (paths and rules only, never the values).
 */
export function parseInput<S extends z.ZodType>(input: unknown, schema: S, what: string): ParseResult<z.output<S>> {
  const result = schema.safeParse(input);
  if (!result.success) {
    return {
      ok: false,
      response: jsonError("validation_error", `Invalid ${what}: ${summarizeZodIssues(result.error.issues)}`, 400),
    };
  }
  return { ok: true, data: result.data };
}

/** First value of each named query parameter (absent → undefined) for zod parsing. */
export function pickQuery(searchParams: URLSearchParams, keys: readonly string[]): Record<string, string | undefined> {
  return Object.fromEntries(keys.map((key) => [key, searchParams.get(key) ?? undefined]));
}
