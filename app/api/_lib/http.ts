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

/**
 * Reads and validates a JSON body. Invalid JSON, an oversized body, or a schema
 * failure → 400 validation_error with a value-free summary.
 */
export async function parseJsonBody<S extends z.ZodType>(
  request: Request,
  schema: S,
): Promise<ParseResult<z.output<S>>> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, response: jsonError("validation_error", "Could not read request body", 400) };
  }
  if (new TextEncoder().encode(text).length > MAX_JSON_BODY_BYTES) {
    return { ok: false, response: jsonError("validation_error", "Request body is too large", 400) };
  }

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
