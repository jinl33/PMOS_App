/**
 * The single gateway to an LLM (SPEC §2, §5; AGENTS.md "LLM rules").
 *
 * - Providers: mock (default; deterministic, offline), gemini (@google/genai
 *   Structured Outputs), ollama (/api/chat with a JSON-schema `format`).
 * - Inputs are typed: a provider only ever receives a SystemPrompt (module
 *   constants in lib/ai) and a SanitizedLlmPayload (built only by
 *   lib/ai/sanitize.ts). `payload.json` is the ONLY user content sent.
 * - callLlmJson never throws. Right before the provider call it re-runs
 *   assertNoPii on the exact payload (assertSanitizedPayload); it owns the
 *   AbortController, aborts at timeoutMs, races the call against the timer
 *   (the losing promise always has a handler attached), classifies errors,
 *   JSON-parses string output and zod-validates it.
 * - Error messages never contain the payload, the note, or the API key.
 */
import type { GoogleGenAI } from "@google/genai";
import type { z } from "zod";
import { getLlmEnv, type LlmEnv } from "../server/env";
import { createMockProvider } from "./mockProvider";
import { assertSanitizedPayload, PiiLeakError, type SanitizedLlmPayload } from "./sanitize";

/* ------------------------------------------------------------------ */
/* Contract                                                            */
/* ------------------------------------------------------------------ */

export type LlmTask = "parse_note" | "weekly_brief" | "clinic_brief";

declare const SYSTEM_PROMPT: unique symbol;
/** A system prompt written in lib/ai (module-level constants only), never user text. */
export type SystemPrompt = string & { readonly [SYSTEM_PROMPT]: true };

/** Brands a module-level prompt constant. Throws on an empty prompt. */
export function defineSystemPrompt(text: string): SystemPrompt {
  const prompt = text.trim();
  if (prompt === "") throw new Error("defineSystemPrompt: prompt must not be empty");
  return prompt as SystemPrompt;
}

export interface LlmJsonRequest {
  task: LlmTask;
  system: SystemPrompt;
  payload: SanitizedLlmPayload;
  /** JSON schema in the SPEC §5.1 (OpenAPI-style, `nullable: true`) dialect. */
  jsonSchema: Record<string, unknown>;
  timeoutMs: number;
  signal: AbortSignal;
}

export interface LlmProvider {
  readonly name: "mock" | "gemini" | "ollama" | string;
  readonly model: string;
  /** Returns parsed JSON or a JSON string. May throw; callLlmJson classifies. */
  generateJson(req: LlmJsonRequest): Promise<unknown>;
}

export type LlmFailureReason = "timeout" | "provider_error" | "invalid_output" | "pii_blocked" | "not_configured";

export type LlmResult<T> =
  | { ok: true; data: T; modelUsed: string }
  | { ok: false; reason: LlmFailureReason; modelUsed: string };

/** modelUsed when no provider could be resolved (invalid LLM env). */
export const UNCONFIGURED_MODEL_USED = "unconfigured";
/** Structured-output temperature for every live provider (SPEC §5.1). */
export const LLM_TEMPERATURE = 0.1;

/** A classified provider failure. The message is generic: no payload, note, or key. */
export class LlmProviderError extends Error {
  readonly reason: LlmFailureReason;

  constructor(reason: LlmFailureReason, message: string) {
    super(message);
    this.name = "LlmProviderError";
    this.reason = reason;
  }
}

export const modelLabel = (provider: Pick<LlmProvider, "name" | "model">) => `${provider.name}:${provider.model}`;

/* ------------------------------------------------------------------ */
/* Schema dialects                                                     */
/* ------------------------------------------------------------------ */

/**
 * SPEC §5.1 schemas use OpenAPI's `nullable: true` (what Gemini's
 * `responseSchema` expects). Ollama's `format` takes standard JSON Schema, so
 * `nullable` becomes a `["<type>", "null"]` type union (and `null` joins any
 * `enum`). Pure; nested `properties`, `items` and `anyOf` branches are
 * converted recursively; `enum` values are kept as they are.
 */
export function toStandardJsonSchema(schema: unknown): unknown {
  if (schema === null || typeof schema !== "object" || Array.isArray(schema)) return schema;
  const source = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key === "nullable") continue;
    if (key === "properties" && value !== null && typeof value === "object") {
      out[key] = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toStandardJsonSchema(v)]));
    } else if (key === "items") {
      out[key] = toStandardJsonSchema(value);
    } else if (key === "anyOf" && Array.isArray(value)) {
      out[key] = value.map(toStandardJsonSchema);
    } else {
      out[key] = value;
    }
  }
  if (source.nullable === true) {
    if (typeof out.type === "string") out.type = [out.type, "null"];
    if (Array.isArray(out.enum)) out.enum = [...out.enum, null];
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Live providers                                                      */
/* ------------------------------------------------------------------ */

/**
 * Gemini via @google/genai `ai.models.generateContent`: systemInstruction,
 * responseMimeType "application/json", responseSchema (SPEC dialect; the SDK
 * upper-cases types and keeps `nullable`), temperature 0.1, and
 * `config.abortSignal` (supported by the SDK: it cancels the client request;
 * callLlmJson also races the call, so the timeout holds regardless). No
 * `retryOptions` is set, so the SDK makes a single attempt.
 */
function createGeminiProvider(apiKey: string | null, model: string): LlmProvider {
  let client: GoogleGenAI | null = null;
  return {
    name: "gemini",
    model,
    async generateJson(req) {
      if (apiKey === null) throw new LlmProviderError("not_configured", "Gemini is selected but no API key is configured");
      if (client === null) {
        // Loaded lazily so the mock/ollama paths never import the SDK.
        const sdk = await import("@google/genai");
        client = new sdk.GoogleGenAI({ apiKey });
      }
      const response = await client.models.generateContent({
        model,
        contents: [{ role: "user", parts: [{ text: req.payload.json }] }],
        config: {
          systemInstruction: req.system,
          responseMimeType: "application/json",
          responseSchema: req.jsonSchema,
          temperature: LLM_TEMPERATURE,
          abortSignal: req.signal,
        },
      });
      const text = response.text;
      if (typeof text !== "string" || text.trim() === "") {
        throw new LlmProviderError("invalid_output", "Gemini returned no text");
      }
      return text;
    },
  };
}

/**
 * Ollama via POST {OLLAMA_BASE_URL}/api/chat with stream false, `format` = the
 * schema as standard JSON Schema, temperature 0.1, [system, user(payload.json)]
 * messages, and the abort signal. Non-2xx → provider_error; a refused
 * connection (fetch TypeError) → provider_error; missing message.content →
 * invalid_output. The returned string is JSON-parsed by callLlmJson.
 */
function createOllamaProvider(baseUrl: string, model: string): LlmProvider {
  return {
    name: "ollama",
    model,
    async generateJson(req) {
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          stream: false,
          format: toStandardJsonSchema(req.jsonSchema),
          options: { temperature: LLM_TEMPERATURE },
          messages: [
            { role: "system", content: req.system },
            { role: "user", content: req.payload.json },
          ],
        }),
        signal: req.signal,
      });
      if (!response.ok) throw new LlmProviderError("provider_error", `Ollama returned HTTP ${response.status}`);
      const body: unknown = await response.json().catch(() => null);
      const content = (body as { message?: { content?: unknown } } | null)?.message?.content;
      if (typeof content !== "string") throw new LlmProviderError("invalid_output", "Ollama response had no message content");
      return content;
    },
  };
}

/* ------------------------------------------------------------------ */
/* Provider selection                                                  */
/* ------------------------------------------------------------------ */

type ProviderEnv = Pick<LlmEnv, "LLM_PROVIDER" | "GEMINI_API_KEY" | "GEMINI_MODEL" | "OLLAMA_BASE_URL" | "OLLAMA_MODEL">;
const PROVIDER_ENV_KEYS = ["LLM_PROVIDER", "GEMINI_API_KEY", "GEMINI_MODEL", "OLLAMA_BASE_URL", "OLLAMA_MODEL"] as const;

let testOverride: LlmProvider | null = null;
let memo: { env: ProviderEnv; provider: LlmProvider } | null = null;

function createProvider(env: ProviderEnv): LlmProvider {
  if (env.LLM_PROVIDER === "gemini") return createGeminiProvider(env.GEMINI_API_KEY, env.GEMINI_MODEL);
  if (env.LLM_PROVIDER === "ollama") return createOllamaProvider(env.OLLAMA_BASE_URL, env.OLLAMA_MODEL);
  return createMockProvider();
}

/**
 * The configured provider (getLlmEnv()), memoized until one of the provider
 * env values changes. A test override (__setLlmProviderForTests) wins. Throws
 * EnvError on an invalid LLM env; callLlmJson maps that to not_configured.
 * A gemini provider without GEMINI_API_KEY is still returned: its calls fail
 * with not_configured.
 */
export function getLlmProvider(): LlmProvider {
  if (testOverride !== null) return testOverride;
  const env = getLlmEnv();
  if (memo !== null && PROVIDER_ENV_KEYS.every((key) => memo?.env[key] === env[key])) return memo.provider;
  const snapshot: ProviderEnv = {
    LLM_PROVIDER: env.LLM_PROVIDER,
    GEMINI_API_KEY: env.GEMINI_API_KEY,
    GEMINI_MODEL: env.GEMINI_MODEL,
    OLLAMA_BASE_URL: env.OLLAMA_BASE_URL,
    OLLAMA_MODEL: env.OLLAMA_MODEL,
  };
  memo = { env: snapshot, provider: createProvider(snapshot) };
  return memo.provider;
}

/** Test-only: force getLlmProvider() to return `provider` (null restores env selection). */
export function __setLlmProviderForTests(provider: LlmProvider | null): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("__setLlmProviderForTests is only available when NODE_ENV is 'test'");
  }
  testOverride = provider;
}

/* ------------------------------------------------------------------ */
/* callLlmJson                                                         */
/* ------------------------------------------------------------------ */

const TIMED_OUT: unique symbol = Symbol("llm-timeout");

function classifyError(err: unknown): LlmFailureReason {
  if (err instanceof LlmProviderError) return err.reason;
  if (err instanceof PiiLeakError) return "pii_blocked";
  const name = (err as { name?: unknown } | null | undefined)?.name;
  if (name === "AbortError" || name === "TimeoutError") return "timeout";
  return "provider_error";
}

/**
 * Runs the provider call under an AbortController. At timeoutMs the race is
 * settled as a timeout FIRST, then the signal is aborted (with an
 * LlmProviderError("timeout") reason), so an abort-triggered rejection can
 * never win and is still handled.
 */
async function generateWithTimeout(
  provider: LlmProvider,
  input: Omit<LlmJsonRequest, "signal">,
): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => {
      resolve(TIMED_OUT);
      controller.abort(new LlmProviderError("timeout", "LLM call timed out"));
    }, input.timeoutMs);
  });
  const call = Promise.resolve().then(() => provider.generateJson({ ...input, signal: controller.signal }));
  // The loser of the race must never surface as an unhandled rejection.
  call.catch(() => undefined);
  try {
    const winner = await Promise.race([call, timeout]);
    if (winner === TIMED_OUT) throw new LlmProviderError("timeout", "LLM call timed out");
    return winner;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Calls the provider for JSON and validates it with `schema`. NEVER throws.
 * modelUsed = `${name}:${model}` (UNCONFIGURED_MODEL_USED when no provider
 * resolves). Failure reasons:
 * - not_configured: invalid LLM env, or gemini without GEMINI_API_KEY;
 * - pii_blocked: the payload fails assertSanitizedPayload (or a provider throws PiiLeakError);
 * - timeout: no answer within timeoutMs (or an AbortError/TimeoutError);
 * - provider_error: HTTP/network/SDK errors and anything unexpected;
 * - invalid_output: non-JSON text or a zod schema mismatch.
 */
export async function callLlmJson<T>(
  input: {
    task: LlmTask;
    system: SystemPrompt;
    payload: SanitizedLlmPayload;
    jsonSchema: Record<string, unknown>;
    timeoutMs: number;
  },
  schema: z.ZodType<T>,
  provider?: LlmProvider,
): Promise<LlmResult<T>> {
  let active: LlmProvider;
  try {
    active = provider ?? getLlmProvider();
  } catch {
    return { ok: false, reason: "not_configured", modelUsed: UNCONFIGURED_MODEL_USED };
  }
  const modelUsed = modelLabel(active);
  const fail = (reason: LlmFailureReason): LlmResult<T> => ({ ok: false, reason, modelUsed });

  try {
    assertSanitizedPayload(input.payload);
  } catch {
    return fail("pii_blocked");
  }

  let raw: unknown;
  try {
    raw = await generateWithTimeout(active, input);
  } catch (err) {
    return fail(classifyError(err));
  }

  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return fail("invalid_output");
    }
  }
  try {
    const parsed = schema.safeParse(value);
    return parsed.success ? { ok: true, data: parsed.data, modelUsed } : fail("invalid_output");
  } catch {
    return fail("invalid_output");
  }
}
