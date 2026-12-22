import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MOCK_MODEL } from "@/lib/ai/mockProvider";
import {
  __setLlmProviderForTests,
  callLlmJson,
  defineSystemPrompt,
  getLlmProvider,
  LLM_TEMPERATURE,
  LlmProviderError,
  modelLabel,
  toStandardJsonSchema,
  UNCONFIGURED_MODEL_USED,
  type LlmJsonRequest,
  type LlmProvider,
} from "@/lib/ai/provider";
import { PiiLeakError, toSanitizedLlmPayload, type SanitizedLlmPayload } from "@/lib/ai/sanitize";
import { BriefSelectionSchema } from "@/lib/ai/generateBrief";
import { PARSE_NOTE_JSON_SCHEMA } from "@/lib/ai/parseNote";
import { ParsedNoteSchema } from "@/lib/domain/types";

/* ------------------------------------------------------------------ */
/* Fakes                                                               */
/* ------------------------------------------------------------------ */

const genai = vi.hoisted(() => ({ ctor: vi.fn(), generateContent: vi.fn() }));
vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    models = { generateContent: genai.generateContent };
    constructor(options: unknown) {
      genai.ctor(options);
    }
  },
}));

const SYSTEM = defineSystemPrompt("Test system prompt.");
const OK_SCHEMA = z.object({ ok: z.boolean() });
const OK_JSON_SCHEMA = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };
const PAYLOAD = toSanitizedLlmPayload({ task: "parse_note", note: "저녁 한약도 먹음", todaySoFar: null }, {});

const request = (over: Partial<Parameters<typeof callLlmJson>[0]> = {}) => ({
  task: "parse_note" as const,
  system: SYSTEM,
  payload: PAYLOAD,
  jsonSchema: OK_JSON_SCHEMA,
  timeoutMs: 2_000,
  ...over,
});

/** A provider whose generateJson is `impl`, recording every request. */
function fakeProvider(impl: (req: LlmJsonRequest) => Promise<unknown>): LlmProvider & { calls: LlmJsonRequest[] } {
  const calls: LlmJsonRequest[] = [];
  return {
    name: "fake",
    model: "fake-1",
    calls,
    generateJson: (req) => {
      calls.push(req);
      return impl(req);
    },
  };
}

/** Rejects with the signal's reason once it aborts; never settles otherwise. */
const untilAborted = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));

async function collectUnhandled<T>(run: () => Promise<T>): Promise<{ value: T; unhandled: unknown[] }> {
  const unhandled: unknown[] = [];
  const listener = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", listener);
  try {
    const value = await run();
    await new Promise((resolve) => setTimeout(resolve, 30));
    return { value, unhandled };
  } finally {
    process.off("unhandledRejection", listener);
  }
}

afterEach(() => {
  // Restore env first: __setLlmProviderForTests throws while NODE_ENV is stubbed away from "test".
  vi.unstubAllEnvs();
  __setLlmProviderForTests(null);
  vi.unstubAllGlobals();
  genai.ctor.mockReset();
  genai.generateContent.mockReset();
});

/* ------------------------------------------------------------------ */
/* Contract helpers                                                    */
/* ------------------------------------------------------------------ */

describe("defineSystemPrompt / modelLabel", () => {
  it("trims and brands a prompt; rejects an empty one", () => {
    expect(defineSystemPrompt("  hello \n")).toBe("hello");
    expect(() => defineSystemPrompt(" \n ")).toThrow(/empty/u);
  });

  it("formats modelUsed as name:model", () => {
    expect(modelLabel({ name: "gemini", model: "gemini-2.5-flash" })).toBe("gemini:gemini-2.5-flash");
  });
});

describe("toStandardJsonSchema", () => {
  it("turns OpenAPI nullable fields into JSON Schema type unions, recursively", () => {
    const out = toStandardJsonSchema(PARSE_NOTE_JSON_SCHEMA);
    expect(out).toMatchObject({
      properties: {
        han_yak_count: { type: ["integer", "null"], minimum: 0 },
        han_yak_scope: { type: ["string", "null"], enum: ["day_total", "additional", null] },
        body_signals: { properties: { digestion: { type: ["string", "null"], enum: ["poor", "ok", "good", null] } } },
        supplements_taken: { type: "array", items: { type: "string" } },
      },
      required: ["body_signals", "supplements_taken"],
    });
    expect(JSON.stringify(out)).not.toContain("nullable");
    // The source schema is untouched.
    expect(PARSE_NOTE_JSON_SCHEMA).toMatchObject({ properties: { han_yak_count: { nullable: true } } });
  });

  it("passes non-objects, arrays and odd shapes through", () => {
    expect(toStandardJsonSchema("x")).toBe("x");
    expect(toStandardJsonSchema(null)).toBeNull();
    expect(toStandardJsonSchema([1, 2])).toEqual([1, 2]);
    expect(toStandardJsonSchema({ properties: null, nullable: true, type: ["integer"] })).toEqual({
      properties: null,
      type: ["integer"],
    });
    expect(toStandardJsonSchema({ nullable: false, type: "string" })).toEqual({ type: "string" });
  });
});

/* ------------------------------------------------------------------ */
/* Provider selection                                                  */
/* ------------------------------------------------------------------ */

describe("getLlmProvider / __setLlmProviderForTests", () => {
  it("defaults to the mock provider under test env and memoizes it", () => {
    const provider = getLlmProvider();
    expect(provider.name).toBe("mock");
    expect(provider.model).toBe(MOCK_MODEL);
    expect(getLlmProvider()).toBe(provider);
  });

  it("re-selects when a provider env value changes", () => {
    const mock = getLlmProvider();
    vi.stubEnv("LLM_PROVIDER", "ollama");
    vi.stubEnv("OLLAMA_MODEL", "llama-test");
    const ollama = getLlmProvider();
    expect(ollama).toMatchObject({ name: "ollama", model: "llama-test" });
    vi.stubEnv("LLM_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_MODEL", "gemini-test");
    expect(getLlmProvider()).toMatchObject({ name: "gemini", model: "gemini-test" });
    vi.unstubAllEnvs();
    const again = getLlmProvider();
    expect(again.name).toBe("mock");
    expect(again).not.toBe(mock);
  });

  it("returns the test override, and null restores env selection", () => {
    const fake = fakeProvider(async () => ({ ok: true }));
    __setLlmProviderForTests(fake);
    expect(getLlmProvider()).toBe(fake);
    __setLlmProviderForTests(null);
    expect(getLlmProvider().name).toBe("mock");
  });

  it("refuses to run outside the test environment", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => __setLlmProviderForTests(null)).toThrow(/only available/u);
  });

  it("throws EnvError on an invalid LLM env, which callLlmJson reports as not_configured", async () => {
    vi.stubEnv("OLLAMA_BASE_URL", "not a url");
    expect(() => getLlmProvider()).toThrow(/OLLAMA_BASE_URL/u);
    await expect(callLlmJson(request(), OK_SCHEMA)).resolves.toEqual({
      ok: false,
      reason: "not_configured",
      modelUsed: UNCONFIGURED_MODEL_USED,
    });
  });
});

/* ------------------------------------------------------------------ */
/* Mock provider                                                       */
/* ------------------------------------------------------------------ */

describe("mock provider", () => {
  it("is deterministic and labelled mock:mock-v1", async () => {
    const first = await callLlmJson(request({ jsonSchema: PARSE_NOTE_JSON_SCHEMA }), ParsedNoteSchema);
    const second = await callLlmJson(request({ jsonSchema: PARSE_NOTE_JSON_SCHEMA }), ParsedNoteSchema);
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      ok: true,
      modelUsed: "mock:mock-v1",
      data: { han_yak_count: 1, han_yak_scope: "additional" },
    });
  });

  it("returns {} (invalid_output) for an unknown task or a malformed brief payload", async () => {
    const odd = toSanitizedLlmPayload(["not", "an", "object"], {});
    const result = await callLlmJson(
      request({ task: "weekly_brief", payload: odd }),
      BriefSelectionSchema,
    );
    expect(result).toEqual({ ok: false, reason: "invalid_output", modelUsed: "mock:mock-v1" });
    const unknownTask = await callLlmJson(request({ task: "other" as never }), OK_SCHEMA);
    expect(unknownTask).toMatchObject({ ok: false, reason: "invalid_output" });
    const noNote = await callLlmJson(
      request({ payload: toSanitizedLlmPayload({ task: "parse_note" }, {}), jsonSchema: PARSE_NOTE_JSON_SCHEMA }),
      ParsedNoteSchema,
    );
    expect(noNote).toMatchObject({ ok: true, data: { han_yak_count: null, supplements_taken: [] } });
  });
});

/* ------------------------------------------------------------------ */
/* Gemini                                                              */
/* ------------------------------------------------------------------ */

describe("gemini provider", () => {
  const KEY = "test-gemini-key-not-real-0123456789";

  function useGemini(key: string | null = KEY) {
    vi.stubEnv("LLM_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_API_KEY", key ?? "");
    vi.stubEnv("GEMINI_MODEL", "gemini-test-model");
  }

  it("sends model, systemInstruction, JSON mime type, schema, temperature 0.1 and the abort signal", async () => {
    useGemini();
    genai.generateContent.mockResolvedValue({ text: '{"ok":true}' });
    const result = await callLlmJson(request(), OK_SCHEMA);
    expect(result).toEqual({ ok: true, data: { ok: true }, modelUsed: "gemini:gemini-test-model" });

    expect(genai.ctor).toHaveBeenCalledWith({ apiKey: KEY });
    const params = genai.generateContent.mock.calls[0][0];
    expect(params).toMatchObject({
      model: "gemini-test-model",
      contents: [{ role: "user", parts: [{ text: PAYLOAD.json }] }],
      config: {
        systemInstruction: SYSTEM,
        responseMimeType: "application/json",
        responseSchema: OK_JSON_SCHEMA,
        temperature: LLM_TEMPERATURE,
      },
    });
    expect(params.config.abortSignal).toBeInstanceOf(AbortSignal);
    expect(LLM_TEMPERATURE).toBe(0.1);

    // The client is created once per provider.
    await callLlmJson(request(), OK_SCHEMA);
    expect(genai.ctor).toHaveBeenCalledTimes(1);
    expect(genai.generateContent).toHaveBeenCalledTimes(2);
  });

  it("without GEMINI_API_KEY → not_configured, and the SDK is never called", async () => {
    useGemini(null);
    const result = await callLlmJson(request(), OK_SCHEMA);
    expect(result).toEqual({ ok: false, reason: "not_configured", modelUsed: "gemini:gemini-test-model" });
    expect(genai.ctor).not.toHaveBeenCalled();
    expect(genai.generateContent).not.toHaveBeenCalled();
  });

  it("never echoes the API key, even when the SDK error message contains it", async () => {
    useGemini();
    genai.generateContent.mockRejectedValue(new Error(`API key ${KEY} rejected`));
    const result = await callLlmJson(request(), OK_SCHEMA);
    expect(result).toEqual({ ok: false, reason: "provider_error", modelUsed: "gemini:gemini-test-model" });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it.each([
    ["no text", { text: undefined }],
    ["blank text", { text: "  " }],
  ])("%s → invalid_output", async (_label, response) => {
    useGemini();
    genai.generateContent.mockResolvedValue(response);
    expect(await callLlmJson(request(), OK_SCHEMA)).toMatchObject({ ok: false, reason: "invalid_output" });
  });

  it("aborts the SDK call at the timeout", async () => {
    useGemini();
    genai.generateContent.mockImplementation((params: { config: { abortSignal: AbortSignal } }) =>
      untilAborted(params.config.abortSignal),
    );
    const { value, unhandled } = await collectUnhandled(() => callLlmJson(request({ timeoutMs: 50 }), OK_SCHEMA));
    expect(value).toMatchObject({ ok: false, reason: "timeout" });
    const signal = genai.generateContent.mock.calls[0][0].config.abortSignal as AbortSignal;
    expect(signal.aborted).toBe(true);
    expect(unhandled).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Ollama                                                              */
/* ------------------------------------------------------------------ */

describe("ollama provider", () => {
  function useOllama(fetchImpl: (url: string, init: RequestInit) => Promise<Response>) {
    vi.stubEnv("LLM_PROVIDER", "ollama");
    vi.stubEnv("OLLAMA_BASE_URL", "http://ollama.test:11434/");
    vi.stubEnv("OLLAMA_MODEL", "qwen-test");
    const fetchMock = vi.fn(fetchImpl);
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }
  const chatResponse = (content: unknown, status = 200) =>
    new Response(JSON.stringify({ message: { role: "assistant", content } }), { status });

  it("POSTs /api/chat with stream false, a JSON-schema format, temperature 0.1, and only the payload as user content", async () => {
    const fetchMock = useOllama(async () => chatResponse('{"ok":true}'));
    const result = await callLlmJson(request({ jsonSchema: PARSE_NOTE_JSON_SCHEMA }), z.object({}).passthrough());
    expect(result).toMatchObject({ ok: true, modelUsed: "ollama:qwen-test", data: { ok: true } });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://ollama.test:11434/api/chat");
    expect(init.method).toBe("POST");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({
      model: "qwen-test",
      stream: false,
      format: toStandardJsonSchema(PARSE_NOTE_JSON_SCHEMA),
      options: { temperature: 0.1 },
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: PAYLOAD.json },
      ],
    });
  });

  it.each<[string, () => Promise<Response>, string]>([
    ["HTTP 500", async () => new Response("boom", { status: 500 }), "provider_error"],
    ["a refused connection", async () => Promise.reject(new TypeError("fetch failed")), "provider_error"],
    ["non-JSON content", async () => chatResponse("not json"), "invalid_output"],
    ["a schema mismatch", async () => chatResponse('{"ok":"yes"}'), "invalid_output"],
    ["a non-JSON response body", async () => new Response("<html>", { status: 200 }), "invalid_output"],
    ["a missing message.content", async () => new Response("{}", { status: 200 }), "invalid_output"],
    ["a null body", async () => new Response("null", { status: 200 }), "invalid_output"],
  ])("%s → %s", async (_label, impl, reason) => {
    useOllama(impl);
    expect(await callLlmJson(request(), OK_SCHEMA)).toEqual({ ok: false, reason, modelUsed: "ollama:qwen-test" });
  });

  it("aborts fetch at the timeout", async () => {
    const fetchMock = useOllama((_url, init) => untilAborted(init.signal as AbortSignal));
    const { value, unhandled } = await collectUnhandled(() => callLlmJson(request({ timeoutMs: 50 }), OK_SCHEMA));
    expect(value).toMatchObject({ ok: false, reason: "timeout" });
    expect((fetchMock.mock.calls[0][1].signal as AbortSignal).aborted).toBe(true);
    expect(unhandled).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* callLlmJson                                                         */
/* ------------------------------------------------------------------ */

describe("callLlmJson", () => {
  it("times out a never-resolving provider at timeoutMs, without an unhandled rejection", async () => {
    const hang = fakeProvider(() => new Promise(() => undefined));
    const start = performance.now();
    const { value, unhandled } = await collectUnhandled(() => callLlmJson(request({ timeoutMs: 50 }), OK_SCHEMA, hang));
    const elapsed = performance.now() - start;
    expect(value).toEqual({ ok: false, reason: "timeout", modelUsed: "fake:fake-1" });
    expect(elapsed).toBeGreaterThanOrEqual(45);
    expect(elapsed).toBeLessThan(500);
    expect(hang.calls[0].signal.aborted).toBe(true);
    expect(hang.calls[0].signal.reason).toBeInstanceOf(LlmProviderError);
    expect(unhandled).toEqual([]);
  });

  it("handles a provider that rejects after losing the race", async () => {
    const late = fakeProvider((req) => untilAborted(req.signal).catch(() => Promise.reject(new Error("late"))));
    const { value, unhandled } = await collectUnhandled(() => callLlmJson(request({ timeoutMs: 50 }), OK_SCHEMA, late));
    expect(value).toMatchObject({ ok: false, reason: "timeout" });
    expect(unhandled).toEqual([]);
  });

  it("passes the payload, prompt, schema and an AbortSignal through unchanged", async () => {
    const fake = fakeProvider(async () => ({ ok: true }));
    expect(await callLlmJson(request(), OK_SCHEMA, fake)).toEqual({ ok: true, data: { ok: true }, modelUsed: "fake:fake-1" });
    const [req] = fake.calls;
    expect(req.payload).toBe(PAYLOAD);
    expect(req.system).toBe(SYSTEM);
    expect(req.jsonSchema).toBe(OK_JSON_SCHEMA);
    expect(req.signal.aborted).toBe(false);
  });

  it("JSON-parses string output and validates objects directly", async () => {
    expect(await callLlmJson(request(), OK_SCHEMA, fakeProvider(async () => '{"ok":false}'))).toMatchObject({
      ok: true,
      data: { ok: false },
    });
    expect(await callLlmJson(request(), OK_SCHEMA, fakeProvider(async () => "{oops"))).toMatchObject({
      ok: false,
      reason: "invalid_output",
    });
    expect(await callLlmJson(request(), OK_SCHEMA, fakeProvider(async () => ({ ok: 1 })))).toMatchObject({
      ok: false,
      reason: "invalid_output",
    });
  });

  it("treats a throwing schema as invalid_output", async () => {
    const throwing = OK_SCHEMA.refine(() => {
      throw new Error("refine blew up");
    });
    expect(await callLlmJson(request(), throwing, fakeProvider(async () => ({ ok: true })))).toMatchObject({
      ok: false,
      reason: "invalid_output",
    });
  });

  it("blocks a payload toSanitizedLlmPayload did not build, before calling the provider", async () => {
    const fake = fakeProvider(async () => ({ ok: true }));
    const forged = Object.freeze({ json: '{"note":"010-1234-5678"}' }) as unknown as SanitizedLlmPayload;
    expect(await callLlmJson(request({ payload: forged }), OK_SCHEMA, fake)).toEqual({
      ok: false,
      reason: "pii_blocked",
      modelUsed: "fake:fake-1",
    });
    expect(fake.calls).toHaveLength(0);
  });

  it.each<[string, unknown, string]>([
    ["LlmProviderError(not_configured)", new LlmProviderError("not_configured", "x"), "not_configured"],
    ["LlmProviderError(invalid_output)", new LlmProviderError("invalid_output", "x"), "invalid_output"],
    ["PiiLeakError", new PiiLeakError(["phone"]), "pii_blocked"],
    ["an AbortError", new DOMException("aborted", "AbortError"), "timeout"],
    ["a TimeoutError", new DOMException("timed out", "TimeoutError"), "timeout"],
    ["a generic Error", new Error("boom"), "provider_error"],
    ["a thrown string", "boom", "provider_error"],
    ["a thrown null", null, "provider_error"],
  ])("classifies %s as %s", async (_label, error, reason) => {
    const failing = fakeProvider(async () => Promise.reject(error));
    expect(await callLlmJson(request(), OK_SCHEMA, failing)).toEqual({ ok: false, reason, modelUsed: "fake:fake-1" });
  });

  it("classifies a synchronous throw from generateJson", async () => {
    const sync: LlmProvider = {
      name: "sync",
      model: "s",
      generateJson: () => {
        throw new Error("sync");
      },
    };
    expect(await callLlmJson(request(), OK_SCHEMA, sync)).toEqual({
      ok: false,
      reason: "provider_error",
      modelUsed: "sync:s",
    });
  });
});
