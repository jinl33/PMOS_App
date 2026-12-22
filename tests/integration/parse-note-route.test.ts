/**
 * POST /api/parse-note against the real test DB (SPEC §5.1). LLM_PROVIDER=mock;
 * failure paths use an injected provider (__setLlmProviderForTests). No network.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { POST as parseNote } from "@/app/api/parse-note/route";
import { closePool, getPool } from "@/db";
import { __setLlmProviderForTests, type LlmJsonRequest, type LlmProvider } from "@/lib/ai/provider";
import { PiiLeakError, sanitizeDayContext } from "@/lib/ai/sanitize";
import {
  PARSE_NOTE_FALLBACK_MESSAGE,
  ParseNoteResponseSchema,
  RAW_NOTE_MAX_CHARS,
  RAW_NOTE_STORED_MAX_CHARS,
  type ParsedNote,
} from "@/lib/domain/types";
import { applyParsedMerge, listRegimens } from "@/lib/server/repo";
import {
  bearerRequest,
  cookieRequest,
  expectApiError,
  insertLog,
  insertRegimen,
  resetDb,
  stubIntegrationEnv,
  USER,
  type RequestOptions,
} from "./helpers";

// Pass-through wrappers so single tests can inject faults around phase 1.
vi.mock("@/lib/server/repo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/repo")>();
  return { ...actual, listRegimens: vi.fn(actual.listRegimens), applyParsedMerge: vi.fn(actual.applyParsedMerge) };
});
vi.mock("@/lib/ai/sanitize", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/sanitize")>();
  return { ...actual, sanitizeDayContext: vi.fn(actual.sanitizeDayContext) };
});

const DAY = "2026-12-01";
const OLD = "2020-01-01T00:00:00.000Z";

interface StoredRow {
  han_yak_doses: number | null;
  cycle_signal: string;
  energy_level: number | null;
  body_signals: Record<string, unknown>;
  supplements_taken: string[];
  raw_note: string | null;
  llm_parsed_json: unknown;
  user_verified: boolean;
  updated_at: Date;
}

async function storedRow(date = DAY): Promise<StoredRow | undefined> {
  const { rows } = await getPool().query<StoredRow>(
    `SELECT han_yak_doses, cycle_signal, energy_level, body_signals, supplements_taken, raw_note,
            llm_parsed_json, user_verified, updated_at
       FROM daily_logs WHERE user_id = $1 AND log_date = $2`,
    [USER, date],
  );
  return rows[0];
}

async function post(json: unknown, opts: RequestOptions = {}) {
  const res = await parseNote(await cookieRequest("/api/parse-note", { method: "POST", json, ...opts }));
  return res;
}

async function postOk(json: unknown) {
  const res = await post(json);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  return ParseNoteResponseSchema.parse(await res.json());
}

const EMPTY_PARSE: ParsedNote = { body_signals: {}, supplements_taken: [] };

/** An injected provider: records every request; `answer` decides the outcome. */
function spyProvider(answer: (req: LlmJsonRequest) => Promise<unknown> | unknown) {
  const calls: LlmJsonRequest[] = [];
  const provider: LlmProvider = {
    name: "spy",
    model: "spy-1",
    async generateJson(req) {
      calls.push(req);
      return answer(req);
    },
  };
  return { provider, calls };
}

let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;

/** Every console line written during the test, joined (asserts no note text is logged). */
const consoleText = () => [...warn.mock.calls, ...error.mock.calls].map((args) => args.map(String).join(" ")).join("\n");

beforeEach(async () => {
  stubIntegrationEnv();
  await resetDb();
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  error = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  __setLlmProviderForTests(null);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await closePool();
});

describe("POST /api/parse-note — parsed (mock provider)", () => {
  it("contract: stored han_yak 1 + '저녁 한약도 먹음' → 2 (Option A, additional)", async () => {
    await insertLog(USER, DAY, { hanYakDoses: 1, rawNote: "아침 한약 먹음", updatedAt: OLD });

    const body = await postOk({ logDate: DAY, rawNote: "저녁 한약도 먹음" });

    expect(body.status).toBe("parsed");
    expect(body.message).toBeNull();
    expect(body.parsed).toMatchObject({ han_yak_count: 1, han_yak_scope: "additional" });
    expect(body.log.hanYakDoses).toBe(2);
    expect(body.appliedFields).toContain("hanYakDoses");
    expect(body.log.rawNote).toBe("아침 한약 먹음\n저녁 한약도 먹음");
    expect(body.log.userVerified).toBe(false);
    expect(body.log.llmParsedJson).toEqual(body.parsed);

    const row = await storedRow();
    expect(row?.han_yak_doses).toBe(2);
    expect(row?.raw_note).toBe("아침 한약 먹음\n저녁 한약도 먹음");
    expect(row?.user_verified).toBe(false);
    expect(row?.llm_parsed_json).toEqual(body.parsed);
    expect(row?.updated_at.getTime()).toBeGreaterThan(new Date(OLD).getTime());
  });

  it("day_total never exceeds the stated total: stored 1 + '오늘 한약 두 번 다 먹음' → 2", async () => {
    await insertLog(USER, DAY, { hanYakDoses: 1 });
    const body = await postOk({ logDate: DAY, rawNote: "오늘 한약 두 번 다 먹음" });
    expect(body.log.hanYakDoses).toBe(2);
  });

  it("creates the day's row when none exists (raw_note = the note)", async () => {
    const body = await postOk({ logDate: DAY, rawNote: "아침 한약만 먹음" });
    expect(body.status).toBe("parsed");
    expect(body.log.logDate).toBe(DAY);
    expect(body.log.hanYakDoses).toBe(1);
    expect(body.log.rawNote).toBe("아침 한약만 먹음");
    expect((await storedRow())?.raw_note).toBe("아침 한약만 먹음");
  });

  it("keeps tapped fields the note does not mention; merges body signals per key; unions supplements", async () => {
    await insertLog(USER, DAY, {
      hanYakDoses: 2,
      energyLevel: 3,
      bodySignals: { mood: "calm", digestion: "good" },
      supplementsTaken: ["Inositol"],
    });

    const body = await postOk({ logDate: DAY, rawNote: "손발 차가움. took vitamin D and inositol" });

    expect(body.status).toBe("parsed");
    expect(body.log.hanYakDoses).toBe(2);
    expect(body.log.energyLevel).toBe(3);
    expect(body.log.bodySignals).toMatchObject({ mood: "calm", digestion: "good", cold_hands_feet: true });
    expect(body.appliedFields).toContain("bodySignals.cold_hands_feet");
    expect(body.appliedFields).not.toContain("hanYakDoses");
    expect(body.log.supplementsTaken.map((s) => s.toLowerCase()).sort()).toEqual(["inositol", "vitamin d"]);
  });

  it("a blank stored raw_note is replaced, not prefixed with a newline", async () => {
    await insertLog(USER, DAY, { rawNote: "   " });
    const body = await postOk({ logDate: DAY, rawNote: "피곤함" });
    expect(body.log.rawNote).toBe("피곤함");
  });

  it("trims the submitted note before storing it", async () => {
    const body = await postOk({ logDate: DAY, rawNote: "  피곤함 \n" });
    expect(body.log.rawNote).toBe("피곤함");
    expect(body.log.energyLevel).toBe(1);
  });

  it("works with the Shortcut bearer (no Origin) and resolves to DEFAULT_USER_ID", async () => {
    await insertLog(USER, DAY, { hanYakDoses: 1 });
    const res = await parseNote(
      bearerRequest("/api/parse-note", { method: "POST", json: { logDate: DAY, rawNote: "저녁 한약도 먹음" } }),
    );
    expect(res.status).toBe(200);
    const body = ParseNoteResponseSchema.parse(await res.json());
    expect(body.log.hanYakDoses).toBe(2);
    expect((await storedRow())?.han_yak_doses).toBe(2);
  });

  it("concurrent notes both land: two '저녁 한약도 먹음' from 0 → 2, both notes appended", async () => {
    await insertLog(USER, DAY, { hanYakDoses: 0 });
    const results = await Promise.all([
      postOk({ logDate: DAY, rawNote: "저녁 한약도 먹음" }),
      postOk({ logDate: DAY, rawNote: "밤 한약도 먹음" }),
    ]);
    expect(results.map((r) => r.status)).toEqual(["parsed", "parsed"]);
    const row = await storedRow();
    expect(row?.han_yak_doses).toBe(2);
    expect(row?.raw_note?.split("\n").sort()).toEqual(["밤 한약도 먹음", "저녁 한약도 먹음"].sort());
  });

  it("concurrent notes on a brand-new day both land (insert race → SQL append path)", async () => {
    for (let round = 0; round < 5; round += 1) {
      await resetDb();
      await Promise.all([
        postOk({ logDate: DAY, rawNote: "아침 메모" }),
        postOk({ logDate: DAY, rawNote: "저녁 메모" }),
      ]);
      expect((await storedRow())?.raw_note?.split("\n").sort()).toEqual(["아침 메모", "저녁 메모"].sort());
    }
  });

  it("merges onto the FRESH row: a tap written while the LLM runs is the base for 'additional'", async () => {
    await insertLog(USER, DAY, { hanYakDoses: 1 });
    const { provider } = spyProvider(async () => {
      // A concurrent tap lands between phase 1 and phase 3.
      await getPool().query(
        "UPDATE daily_logs SET han_yak_doses = 2, updated_at = now() WHERE user_id = $1 AND log_date = $2",
        [USER, DAY],
      );
      return { ...EMPTY_PARSE, han_yak_count: 1, han_yak_scope: "additional" };
    });
    __setLlmProviderForTests(provider);

    const body = await postOk({ logDate: DAY, rawNote: "저녁 한약도 먹음" });
    expect(body.log.hanYakDoses).toBe(3);
    expect((await storedRow())?.han_yak_doses).toBe(3);
  });

  it("sends 'today so far' from the row as it was BEFORE this note (not the new note)", async () => {
    await insertLog(USER, DAY, { hanYakDoses: 1, rawNote: "아침 한약 먹음", energyLevel: 2 });
    const { provider, calls } = spyProvider(() => EMPTY_PARSE);
    __setLlmProviderForTests(provider);

    await postOk({ logDate: DAY, rawNote: "저녁 한약도 먹음" });

    expect(calls).toHaveLength(1);
    expect(calls[0].task).toBe("parse_note");
    const payload = JSON.parse(calls[0].payload.json) as {
      note: string;
      todaySoFar: { hanYakDoses: number; priorNote: string; energyLevel: number } | null;
    };
    expect(payload.note).toBe("저녁 한약도 먹음");
    expect(payload.todaySoFar).toMatchObject({ hanYakDoses: 1, energyLevel: 2, priorNote: "아침 한약 먹음" });
  });

  it("sends todaySoFar: null for a new day", async () => {
    const { provider, calls } = spyProvider(() => EMPTY_PARSE);
    __setLlmProviderForTests(provider);
    await postOk({ logDate: DAY, rawNote: "피곤함" });
    expect((JSON.parse(calls[0].payload.json) as { todaySoFar: unknown }).todaySoFar).toBeNull();
  });
});

describe("POST /api/parse-note — PII never reaches the provider", () => {
  it("payload has no clinic name, UUID, user id, phone or email", async () => {
    const clinic = "경희솔한의원";
    const regimenId = await insertRegimen(USER, { type: "han_yak", label: "Batch #2", clinicName: clinic, startedAt: "2026-11-01" });
    await insertLog(USER, DAY, {
      hanYakDoses: 1,
      rawNote: `${clinic} 예약 010-1234-5678`,
      supplementsTaken: ["Inositol"],
    });
    const { provider, calls } = spyProvider(() => EMPTY_PARSE);
    __setLlmProviderForTests(provider);

    const body = await postOk({
      logDate: DAY,
      rawNote: `${clinic}에서 상담. 연락처 010-9876-5432, mail me at jin.lee@example.com, ref ${regimenId}`,
    });

    expect(body.status).toBe("parsed");
    expect(calls).toHaveLength(1);
    const sent = `${calls[0].system}\n${calls[0].payload.json}`;
    expect(sent).not.toContain(clinic);
    expect(sent).not.toContain("경희솔");
    expect(sent).not.toContain(regimenId);
    expect(sent).not.toContain(USER);
    expect(sent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(sent).not.toMatch(/010-?\d{4}-?\d{4}/);
    expect(sent).not.toContain("1234-5678");
    expect(sent).not.toContain("9876-5432");
    expect(sent).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
    // The raw note itself is stored verbatim (user + clinician only).
    expect(body.log.rawNote).toContain(clinic);
  });
});

describe("POST /api/parse-note — fallback keeps raw_note", () => {
  async function expectFallback(rawNote: string, reason: string, language?: "en" | "ko") {
    await insertLog(USER, DAY, { hanYakDoses: 1, energyLevel: 2, rawNote: "아침 한약 먹음", updatedAt: OLD });
    const res = await post({ logDate: DAY, rawNote, ...(language ? { language } : {}) });
    expect(res.status).toBe(200);
    const body = ParseNoteResponseSchema.parse(await res.json());

    expect(body.status).toBe("fallback");
    expect(body.parsed).toBeNull();
    expect(body.appliedFields).toEqual([]);
    expect(body.message).toBe(PARSE_NOTE_FALLBACK_MESSAGE[language ?? "ko"]);
    expect(body.log.rawNote).toBe(`아침 한약 먹음\n${rawNote}`);

    const row = await storedRow();
    expect(row?.raw_note).toBe(`아침 한약 먹음\n${rawNote}`);
    expect(row?.han_yak_doses).toBe(1);
    expect(row?.energy_level).toBe(2);
    expect(row?.llm_parsed_json).toBeNull();
    expect(row?.user_verified).toBe(true);
    expect(row?.updated_at.getTime()).toBeGreaterThan(new Date(OLD).getTime());

    const logged = consoleText();
    expect(logged).toContain(`reason=${reason}`);
    expect(logged).not.toContain(rawNote);
    expect(logged).not.toContain("아침 한약 먹음");
  }

  it("timeout: a never-resolving provider is abandoned after LLM_TIMEOUT_PARSE_MS", async () => {
    vi.stubEnv("LLM_TIMEOUT_PARSE_MS", "1000");
    const { provider, calls } = spyProvider(() => new Promise(() => undefined));
    __setLlmProviderForTests(provider);
    const started = Date.now();
    await expectFallback("저녁 한약도 먹음 (slow)", "timeout");
    expect(calls).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it("provider_error: the provider throws", async () => {
    __setLlmProviderForTests(spyProvider(() => Promise.reject(new Error("HTTP 503"))).provider);
    await expectFallback("저녁 한약도 먹음 (503)", "provider_error");
  });

  it("invalid_output: non-JSON text", async () => {
    __setLlmProviderForTests(spyProvider(() => "definitely not json").provider);
    await expectFallback("저녁 한약도 먹음 (garbled)", "invalid_output", "en");
  });

  it("invalid_output: JSON that fails ParsedNoteSchema", async () => {
    __setLlmProviderForTests(spyProvider(() => ({ han_yak_count: 1 })).provider);
    await expectFallback("저녁 한약도 먹음 (schema)", "invalid_output");
  });

  it("pii_blocked: a PiiLeakError in the provider path is a calm fallback", async () => {
    __setLlmProviderForTests(spyProvider(() => Promise.reject(new PiiLeakError(["phone"]))).provider);
    await expectFallback("저녁 한약도 먹음 (pii)", "pii_blocked");
  });

  it("not_configured: an invalid LLM env never loses the note", async () => {
    vi.stubEnv("LLM_PROVIDER", "not-a-provider");
    await expectFallback("저녁 한약도 먹음 (env)", "not_configured", "en");
  });

  it("fallback on a new day still creates the row with the note", async () => {
    __setLlmProviderForTests(spyProvider(() => Promise.reject(new Error("down"))).provider);
    const res = await post({ logDate: DAY, rawNote: "오늘 메모" });
    const body = ParseNoteResponseSchema.parse(await res.json());
    expect(body.status).toBe("fallback");
    expect(body.log.rawNote).toBe("오늘 메모");
    expect(body.log.hanYakDoses).toBeNull();
    expect((await storedRow())?.raw_note).toBe("오늘 메모");
  });
});

describe("POST /api/parse-note — failures around phase 1", () => {
  const NOTE = "저녁 한약도 먹음, 손발 차가움";

  async function seedTapped() {
    await insertLog(USER, DAY, { hanYakDoses: 1, energyLevel: 2, rawNote: "아침 한약 먹음", updatedAt: OLD });
  }

  it("regimens cannot be loaded → plain 500 BEFORE phase 1: nothing written, no LLM call", async () => {
    await seedTapped();
    vi.mocked(listRegimens).mockRejectedValueOnce(new Error("connection terminated"));
    const { provider, calls } = spyProvider(() => EMPTY_PARSE);
    __setLlmProviderForTests(provider);

    await expectApiError(await post({ logDate: DAY, rawNote: NOTE }), 500, "internal_error");

    const row = await storedRow();
    expect(row?.raw_note).toBe("아침 한약 먹음");
    expect(row?.updated_at.toISOString()).toBe(OLD);
    expect(calls).toHaveLength(0);
    expect(consoleText()).not.toContain(NOTE);
  });

  it("regimens failure on a new day writes no row at all", async () => {
    vi.mocked(listRegimens).mockRejectedValueOnce(new Error("connection terminated"));
    await expectApiError(await post({ logDate: DAY, rawNote: NOTE }), 500, "internal_error");
    expect(await storedRow()).toBeUndefined();
  });

  it("context build fails after phase 1 → calm fallback, raw_note kept, no LLM call", async () => {
    await seedTapped();
    vi.mocked(sanitizeDayContext).mockImplementationOnce(() => {
      throw new Error("scrubber exploded");
    });
    const { provider, calls } = spyProvider(() => EMPTY_PARSE);
    __setLlmProviderForTests(provider);

    const res = await post({ logDate: DAY, rawNote: NOTE });
    expect(res.status).toBe(200);
    const body = ParseNoteResponseSchema.parse(await res.json());
    expect(body).toMatchObject({ status: "fallback", parsed: null, appliedFields: [], message: PARSE_NOTE_FALLBACK_MESSAGE.ko });
    expect(body.log.rawNote).toBe(`아침 한약 먹음\n${NOTE}`);
    expect(calls).toHaveLength(0);

    const row = await storedRow();
    expect(row?.raw_note).toBe(`아침 한약 먹음\n${NOTE}`);
    expect(row).toMatchObject({ han_yak_doses: 1, energy_level: 2, llm_parsed_json: null, user_verified: true });
    expect(consoleText()).toContain("reason=context_failed");
    expect(consoleText()).not.toContain(NOTE);
  });

  it("phase-3 merge fails → calm fallback, raw_note kept, tapped fields unchanged", async () => {
    await seedTapped();
    vi.mocked(applyParsedMerge).mockRejectedValueOnce(new Error("deadlock detected"));
    const { provider, calls } = spyProvider(() => ({
      ...EMPTY_PARSE,
      han_yak_count: 1,
      han_yak_scope: "additional",
      body_signals: { cold_hands_feet: true },
    }));
    __setLlmProviderForTests(provider);

    const res = await post({ logDate: DAY, rawNote: NOTE, language: "en" });
    expect(res.status).toBe(200);
    const body = ParseNoteResponseSchema.parse(await res.json());
    expect(body).toMatchObject({ status: "fallback", parsed: null, appliedFields: [], message: PARSE_NOTE_FALLBACK_MESSAGE.en });
    expect(body.log.rawNote).toBe(`아침 한약 먹음\n${NOTE}`);
    expect(calls).toHaveLength(1);

    const row = await storedRow();
    expect(row?.raw_note).toBe(`아침 한약 먹음\n${NOTE}`);
    expect(row).toMatchObject({ han_yak_doses: 1, energy_level: 2, body_signals: {}, llm_parsed_json: null, user_verified: true });
    expect(consoleText()).toContain("reason=merge_failed");
    expect(consoleText()).not.toContain(NOTE);
    expect(consoleText()).not.toContain("deadlock detected");
  });
});

describe("POST /api/parse-note — stored raw_note cap (RAW_NOTE_STORED_MAX_CHARS)", () => {
  const NOTE = "저녁 한약도 먹음";
  /** A stored note that leaves exactly `room` characters after the "\n" separator. */
  const priorWithRoom = (room: number) => "가".repeat(RAW_NOTE_STORED_MAX_CHARS - 1 - room);

  async function expectRejectedUnchanged(res: Response, prior: string, calls: unknown[]) {
    await expectApiError(res, 400, "validation_error");
    const row = await storedRow();
    expect(row?.raw_note).toBe(prior);
    expect(row?.updated_at.toISOString()).toBe(OLD);
    expect(row?.han_yak_doses).toBe(1);
    expect(row?.llm_parsed_json).toBeNull();
    expect(row?.user_verified).toBe(true);
    expect(calls).toHaveLength(0);
    expect(consoleText()).not.toContain(NOTE);
  }

  it("an append that lands exactly on the cap succeeds", async () => {
    expect(RAW_NOTE_STORED_MAX_CHARS).toBe(16000);
    const prior = priorWithRoom(NOTE.length);
    await insertLog(USER, DAY, { hanYakDoses: 1, rawNote: prior, updatedAt: OLD });
    const { provider, calls } = spyProvider(() => ({ ...EMPTY_PARSE, han_yak_count: 1, han_yak_scope: "additional" }));
    __setLlmProviderForTests(provider);

    const body = await postOk({ logDate: DAY, rawNote: NOTE });

    expect(body.status).toBe("parsed");
    expect(body.log.rawNote).toBe(`${prior}\n${NOTE}`);
    expect(body.log.rawNote).toHaveLength(RAW_NOTE_STORED_MAX_CHARS);
    expect(body.log.hanYakDoses).toBe(2);
    expect(calls).toHaveLength(1);
  });

  it("cap + 1 → 400 validation_error; row unchanged (raw_note, updated_at); no LLM call", async () => {
    const prior = priorWithRoom(NOTE.length - 1);
    await insertLog(USER, DAY, { hanYakDoses: 1, rawNote: prior, updatedAt: OLD });
    const { provider, calls } = spyProvider(() => EMPTY_PARSE);
    __setLlmProviderForTests(provider);

    await expectRejectedUnchanged(await post({ logDate: DAY, rawNote: NOTE }), prior, calls);
  });

  it("the Shortcut bearer path gets the same 400 with nothing written", async () => {
    const prior = priorWithRoom(0);
    await insertLog(USER, DAY, { hanYakDoses: 1, rawNote: prior, updatedAt: OLD });
    const { provider, calls } = spyProvider(() => EMPTY_PARSE);
    __setLlmProviderForTests(provider);

    const res = await parseNote(bearerRequest("/api/parse-note", { method: "POST", json: { logDate: DAY, rawNote: NOTE } }));
    await expectRejectedUnchanged(res, prior, calls);
  });

  it("a blank stored note is replaced, so a full-size submission never counts the blank against the cap", async () => {
    await insertLog(USER, DAY, { rawNote: " ".repeat(RAW_NOTE_STORED_MAX_CHARS) });
    const note = "가".repeat(RAW_NOTE_MAX_CHARS);
    const body = await postOk({ logDate: DAY, rawNote: note });
    expect(body.log.rawNote).toBe(note);
  });
});

describe("POST /api/parse-note — validation", () => {
  it.each([
    ["empty note", { logDate: DAY, rawNote: "" }],
    ["whitespace-only note", { logDate: DAY, rawNote: "   " }],
    ["note over 2000 chars", { logDate: DAY, rawNote: "가".repeat(2001) }],
    ["bad date", { logDate: "2026-13-01", rawNote: "피곤함" }],
    ["unknown key", { logDate: DAY, rawNote: "피곤함", userId: USER }],
    ["bad language", { logDate: DAY, rawNote: "피곤함", language: "fr" }],
  ])("%s → 400, nothing written", async (_name, json) => {
    await expectApiError(await post(json), 400, "validation_error");
    expect(await storedRow()).toBeUndefined();
  });

  it("a form body → 415 (Shortcuts must send JSON)", async () => {
    const res = await parseNote(
      bearerRequest("/api/parse-note", {
        method: "POST",
        body: "logDate=2026-12-01&rawNote=x",
        contentType: "application/x-www-form-urlencoded",
      }),
    );
    await expectApiError(res, 415, "validation_error");
    expect(await storedRow()).toBeUndefined();
  });

  it("existingLog is accepted as a hint but never overrides the stored row", async () => {
    await insertLog(USER, DAY, { hanYakDoses: 1 });
    const body = await postOk({ logDate: DAY, rawNote: "저녁 한약도 먹음", existingLog: { hanYakDoses: 3 } });
    expect(body.log.hanYakDoses).toBe(2);
  });
});
