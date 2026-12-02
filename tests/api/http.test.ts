import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { isJsonContentType, MAX_JSON_BODY_BYTES, parseJsonBody, withApiErrors } from "@/app/api/_lib/http";

const Schema = z.strictObject({ passcode: z.string().min(1) });
const URL_ = "http://localhost:3000/api/test";

afterEach(() => {
  vi.restoreAllMocks();
});

function post(body: BodyInit | null, headers: Record<string, string> = { "content-type": "application/json" }) {
  return new Request(URL_, { method: "POST", headers, body, duplex: "half" } as RequestInit);
}

/**
 * A stream of `chunkCount` chunks of `chunkSize` bytes that records pulls and
 * cancellation. highWaterMark 0: no pre-buffering, so every pull is a real read.
 */
function trackedStream(chunkSize: number, chunkCount: number) {
  const state = { pulls: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        state.pulls += 1;
        if (state.pulls > chunkCount) return controller.close();
        controller.enqueue(new Uint8Array(chunkSize).fill(0x20));
      },
      cancel() {
        state.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, state };
}

async function errorOf(result: Awaited<ReturnType<typeof parseJsonBody>>) {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("expected failure");
  return { status: result.response.status, body: await result.response.json() };
}

describe("isJsonContentType", () => {
  it.each([
    ["application/json", true],
    ["application/json; charset=utf-8", true],
    ["APPLICATION/JSON;charset=UTF-8", true],
    ["  application/json  ", true],
    ["text/plain", false],
    ["text/plain; charset=utf-8", false],
    ["application/x-www-form-urlencoded", false],
    ["multipart/form-data; boundary=x", false],
    ["application/jsonp", false],
    ["application/json-patch+json", false],
    ["", false],
  ])("%s → %s", (value, expected) => {
    expect(isJsonContentType(value)).toBe(expected);
  });

  it("null → false", () => {
    expect(isJsonContentType(null)).toBe(false);
  });
});

describe("parseJsonBody", () => {
  it("parses a valid JSON body (charset param allowed)", async () => {
    const result = await parseJsonBody(
      post(JSON.stringify({ passcode: "abc" }), { "content-type": "application/json; charset=utf-8" }),
      Schema,
    );
    expect(result).toEqual({ ok: true, data: { passcode: "abc" } });
  });

  it.each([
    ["text/plain", { "content-type": "text/plain" }],
    ["form-urlencoded", { "content-type": "application/x-www-form-urlencoded" }],
    ["multipart", { "content-type": "multipart/form-data; boundary=zzz" }],
    ["missing", {} as Record<string, string>],
  ])("returns 415 for %s Content-Type without reading the body", async (_label, headers) => {
    const { stream, state } = trackedStream(10, 1);
    const request = post(stream, headers);
    const { status, body } = await errorOf(await parseJsonBody(request, Schema));
    expect(status).toBe(415);
    expect(body).toEqual({ error: { code: "validation_error", message: "Content-Type must be application/json" } });
    expect(request.bodyUsed).toBe(false);
    expect(state.pulls).toBe(0);
  });

  it("returns 413 from Content-Length alone, without reading the body", async () => {
    const { stream, state } = trackedStream(10, 1);
    const request = post(stream, {
      "content-type": "application/json",
      "content-length": String(MAX_JSON_BODY_BYTES + 1),
    });
    const { status, body } = await errorOf(await parseJsonBody(request, Schema));
    expect(status).toBe(413);
    expect(body).toEqual({ error: { code: "validation_error", message: "Request body is too large" } });
    expect(request.bodyUsed).toBe(false);
    expect(state.pulls).toBe(0);
  });

  it("returns 413 for a chunked body that exceeds the cap, and stops reading early", async () => {
    const chunk = 8 * 1024;
    const { stream, state } = trackedStream(chunk, 1000); // ~8 MB available
    const { status, body } = await errorOf(await parseJsonBody(post(stream), Schema));
    expect(status).toBe(413);
    expect(body).toEqual({ error: { code: "validation_error", message: "Request body is too large" } });
    expect(state.pulls).toBeLessThan(Math.ceil(MAX_JSON_BODY_BYTES / chunk) + 5);
    expect(state.cancelled).toBe(true);
  });

  it("accepts a body exactly at the cap", async () => {
    const padding = MAX_JSON_BODY_BYTES - JSON.stringify({ passcode: "" }).length;
    const text = JSON.stringify({ passcode: "x".repeat(padding) });
    expect(new TextEncoder().encode(text).length).toBe(MAX_JSON_BODY_BYTES);
    const result = await parseJsonBody(post(text), Schema);
    expect(result.ok).toBe(true);
  });

  it("returns 400 for invalid UTF-8, empty, and malformed JSON bodies", async () => {
    for (const body of [new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]), "", "{not json"]) {
      const { status, body: json } = await errorOf(await parseJsonBody(post(body), Schema));
      expect(status).toBe(400);
      expect(json.error.code).toBe("validation_error");
    }
  });

  it("summarizes schema failures by path without echoing values or unknown key names", async () => {
    const { status, body } = await errorOf(
      await parseJsonBody(post(JSON.stringify({ passcode: 12345, "secret-looking-key": "secret-value" })), Schema),
    );
    expect(status).toBe(400);
    expect(body.error.message).toMatch(/passcode:/);
    expect(body.error.message).toMatch(/1 unrecognized key/);
    expect(body.error.message).not.toMatch(/12345|secret-looking-key|secret-value/);
  });
});

describe("withApiErrors", () => {
  it("turns an unexpected error into a generic 500 and logs details server-side only", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const handler = withApiErrors("test", async () => {
      throw new Error("db password=hunter2 exploded");
    });
    const res = await handler();
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: { code: "internal_error", message: expect.any(String) } });
    expect(text).not.toContain("hunter2");
    expect(errors.mock.calls.flat().join(" ")).toContain("exploded");
  });
});
