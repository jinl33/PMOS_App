/**
 * POST /api/briefs/weekly + /api/briefs/clinic against the real test DB
 * (SPEC §5.2 stale-proof cache, §5.3 deterministic header). LLM_PROVIDER=mock;
 * failures use an injected provider. No network.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { POST as clinicRoute } from "@/app/api/briefs/clinic/route";
import { POST as weeklyRoute } from "@/app/api/briefs/weekly/route";
import { PATCH as patchRegimen } from "@/app/api/regimens/[id]/route";
import { PUT as putLog } from "@/app/api/logs/[date]/route";
import { closePool, getPool } from "@/db";
import * as generateBrief from "@/lib/ai/generateBrief";
import { createMockProvider } from "@/lib/ai/mockProvider";
import { __setLlmProviderForTests, type LlmJsonRequest, type LlmProvider } from "@/lib/ai/provider";
import { PiiLeakError } from "@/lib/ai/sanitize";
import { BriefResponseSchema, BriefSchema, type BriefResponse } from "@/lib/domain/types";
import { todayInTimeZone } from "@/lib/server/clock";
import {
  bearerRequest,
  cookieRequest,
  ctx,
  expectApiError,
  insertBrief,
  insertLog,
  insertRegimen,
  resetDb,
  rowCount,
  seedScenario,
  stubIntegrationEnv,
  USER,
} from "./helpers";

vi.mock("@/lib/ai/generateBrief", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/generateBrief")>();
  return { ...actual, prepareBrief: vi.fn(actual.prepareBrief) };
});

const DAY = "2026-12-01";
const WEEK_FROM = "2026-11-25";
const MOCK_MODEL_USED = "mock:mock-v1";
const { FALLBACK_MODEL_USED } = generateBrief;

type Json = Record<string, unknown>;

async function weekly(json: Json = { dateTo: DAY, language: "en" }) {
  return weeklyRoute(await cookieRequest("/api/briefs/weekly", { method: "POST", json }));
}

async function clinic(json: Json) {
  return clinicRoute(await cookieRequest("/api/briefs/clinic", { method: "POST", json }));
}

async function ok(res: Response | Promise<Response>): Promise<BriefResponse> {
  const r = await res;
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toBe("no-store");
  const json = (await r.json()) as { brief: Json };
  // Only the public DTO fields: no userId, no input_digest.
  expect(Object.keys(json.brief).sort()).toEqual(Object.keys(BriefSchema.shape).sort());
  return BriefResponseSchema.parse(json);
}

const OBGYN_30 = { briefType: "obgyn_visit", lookbackDays: 30, language: "en", dateTo: DAY };

/** Records every request, then answers with `answer` (default: the real offline mock provider). */
function spyProvider(answer?: (req: LlmJsonRequest) => Promise<unknown> | unknown) {
  const mock = createMockProvider();
  const calls: LlmJsonRequest[] = [];
  const provider: LlmProvider = {
    name: "spy",
    model: "spy-1",
    async generateJson(req) {
      calls.push(req);
      return answer ? answer(req) : mock.generateJson(req);
    },
  };
  return { provider, calls };
}

async function digestOf(id: string): Promise<string | null> {
  const { rows } = await getPool().query<{ input_digest: string | null }>(
    "SELECT input_digest FROM generated_briefs WHERE id = $1",
    [id],
  );
  return rows[0].input_digest;
}

let warn: MockInstance<typeof console.warn>;

beforeEach(async () => {
  stubIntegrationEnv();
  await resetDb();
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await seedScenario(USER, "transition-60", DAY);
});
afterEach(() => {
  __setLlmProviderForTests(null);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await closePool();
});

describe("POST /api/briefs/weekly", () => {
  it("generates a 7-day reflection with the mock provider and stores it with a digest", async () => {
    const { brief, cached } = await ok(weekly());
    expect(cached).toBe(false);
    expect(brief).toMatchObject({ briefType: "weekly_reflection", language: "en", dateFrom: WEEK_FROM, dateTo: DAY });
    expect(brief.modelUsed).toBe(MOCK_MODEL_USED);
    expect(brief.computedStats.dateFrom).toBe(WEEK_FROM);
    expect(brief.computedStats.totalDaysInWindow).toBe(7);
    expect(brief.contentMd.trim()).not.toBe("");
    expect(await digestOf(brief.id)).toMatch(/^[0-9a-f]{64}$/);
    expect(await rowCount("generated_briefs", USER)).toBe(1);
  });

  it("defaults: dateTo = today in APP_TIMEZONE, language = ko", async () => {
    const res = await weeklyRoute(await cookieRequest("/api/briefs/weekly", { method: "POST", json: {} }));
    const { brief } = await ok(res);
    expect(brief.dateTo).toBe(todayInTimeZone("Asia/Seoul"));
    expect(brief.language).toBe("ko");
  });

  it("cache hit returns the identical brief (same id, content, createdAt) without a provider call", async () => {
    const first = await ok(weekly());
    const { provider, calls } = spyProvider();
    __setLlmProviderForTests(provider);

    const second = await ok(weekly());
    expect(second.cached).toBe(true);
    expect(second.brief).toEqual(first.brief);
    expect(calls).toHaveLength(0);
    expect(await rowCount("generated_briefs", USER)).toBe(1);
  });

  it("a log edit in the window busts the cache, even when the values do not change", async () => {
    const first = await ok(weekly());
    // Re-save an existing in-window row with its stored userVerified: only updated_at moves.
    const { rows } = await getPool().query<{ log_date: string; user_verified: boolean }>(
      "SELECT log_date, user_verified FROM daily_logs WHERE user_id = $1 AND log_date BETWEEN $2 AND $3 ORDER BY log_date LIMIT 1",
      [USER, WEEK_FROM, DAY],
    );
    expect(rows).toHaveLength(1);
    const date = rows[0].log_date;
    const put = await putLog(
      await cookieRequest(`/api/logs/${date}`, { method: "PUT", json: { userVerified: rows[0].user_verified } }),
      ctx({ date }),
    );
    expect(put.status).toBe(200);

    const second = await ok(weekly());
    expect(second.cached).toBe(false);
    expect(second.brief.id).not.toBe(first.brief.id);
    // Same stats and snippets → same digest: only the updated_at rule busted the cache.
    expect(await digestOf(second.brief.id)).toBe(await digestOf(first.brief.id));
    // The new row is reusable again.
    expect((await ok(weekly())).cached).toBe(true);
  });

  it("an unchanged log outside the window does not bust the cache", async () => {
    await ok(weekly());
    await getPool().query(
      "UPDATE daily_logs SET updated_at = now() WHERE user_id = $1 AND log_date < $2",
      [USER, WEEK_FROM],
    );
    expect((await ok(weekly())).cached).toBe(true);
  });

  it("a log edited while the LLM runs still busts the cache (created_at = snapshot time)", async () => {
    const { provider } = spyProvider(async (req) => {
      await getPool().query(
        "UPDATE daily_logs SET updated_at = now() WHERE user_id = $1 AND log_date = $2",
        [USER, "2026-11-30"],
      );
      return createMockProvider().generateJson(req);
    });
    __setLlmProviderForTests(provider);
    const first = await ok(weekly());
    expect(first.cached).toBe(false);
    __setLlmProviderForTests(null);
    const second = await ok(weekly());
    expect(second.cached).toBe(false);
    expect(await digestOf(second.brief.id)).toBe(await digestOf(first.brief.id));
  });

  it("a regimen edit (no daily_logs change) busts the cache via the digest", async () => {
    const { rows } = await getPool().query<{ id: string }>(
      "SELECT id FROM regimens WHERE user_id = $1 AND type = 'han_yak' ORDER BY started_at DESC LIMIT 1",
      [USER],
    );
    await ok(weekly());
    const patch = await patchRegimen(
      await cookieRequest(`/api/regimens/${rows[0].id}`, { method: "PATCH", json: { label: "Batch renamed" } }),
      ctx({ id: rows[0].id }),
    );
    expect(patch.status).toBe(200);
    expect((await ok(weekly())).cached).toBe(false);
  });

  it("forceRegenerate busts the cache; the newest row is then the cached one", async () => {
    const first = await ok(weekly());
    const forced = await ok(weekly({ dateTo: DAY, language: "en", forceRegenerate: true }));
    expect(forced.cached).toBe(false);
    expect(forced.brief.id).not.toBe(first.brief.id);
    const again = await ok(weekly());
    expect(again.cached).toBe(true);
    expect(again.brief.id).toBe(forced.brief.id);
    expect(await rowCount("generated_briefs", USER)).toBe(2);
  });

  it("language is part of the cache key", async () => {
    expect((await ok(weekly({ dateTo: DAY, language: "en" }))).cached).toBe(false);
    const ko = await ok(weekly({ dateTo: DAY, language: "ko" }));
    expect(ko.cached).toBe(false);
    expect(ko.brief.language).toBe("ko");
    expect((await ok(weekly({ dateTo: DAY, language: "en" }))).cached).toBe(true);
    expect((await ok(weekly({ dateTo: DAY, language: "ko" }))).cached).toBe(true);
  });

  it("dateTo is part of the cache key", async () => {
    await ok(weekly());
    const other = await ok(weekly({ dateTo: "2026-11-30", language: "en" }));
    expect(other.cached).toBe(false);
    expect(other.brief.dateFrom).toBe("2026-11-24");
  });

  it("a row without input_digest (pre-002) is never reused", async () => {
    const fresh = await ok(weekly());
    await getPool().query("DELETE FROM generated_briefs WHERE user_id = $1", [USER]);
    await insertBrief(USER, fresh.brief.computedStats, WEEK_FROM, DAY);
    expect((await ok(weekly())).cached).toBe(false);
  });
});

describe("brief fallback (template) rows are never served from cache", () => {
  it("provider error → fallback-template, stored, and regenerated on the next request", async () => {
    __setLlmProviderForTests(spyProvider(() => Promise.reject(new Error("HTTP 500"))).provider);
    const failed = await ok(weekly());
    expect(failed.cached).toBe(false);
    expect(failed.brief.modelUsed).toBe(FALLBACK_MODEL_USED);
    expect(failed.brief.contentMd).toBe(
      generateBrief.composeFallbackBrief({
        kind: "weekly_reflection",
        language: "en",
        lookbackDays: 7,
        stats: failed.brief.computedStats,
      }),
    );

    const stillFailing = await ok(weekly());
    expect(stillFailing.cached).toBe(false);
    expect(stillFailing.brief.id).not.toBe(failed.brief.id);
    expect(await rowCount("generated_briefs", USER)).toBe(2);

    __setLlmProviderForTests(null);
    const recovered = await ok(weekly());
    expect(recovered.cached).toBe(false);
    expect(recovered.brief.modelUsed).toBe(MOCK_MODEL_USED);
    expect((await ok(weekly())).brief.id).toBe(recovered.brief.id);
  });

  it("timeout (never-resolving provider, LLM_TIMEOUT_BRIEF_MS) → fallback-template", async () => {
    vi.stubEnv("LLM_TIMEOUT_BRIEF_MS", "1000");
    __setLlmProviderForTests(spyProvider(() => new Promise(() => undefined)).provider);
    const { brief, cached } = await ok(clinic(OBGYN_30));
    expect(cached).toBe(false);
    expect(brief.modelUsed).toBe(FALLBACK_MODEL_USED);
    expect(brief.contentMd.startsWith(generateBrief.renderClinicHeaderMd(brief.computedStats, "obgyn_visit", "en", 30))).toBe(
      true,
    );
  });

  it("a narrative that fails the output guard (calendar date) → template", async () => {
    __setLlmProviderForTests(
      spyProvider(() => ({ narrative: "Your next period should start on 2026-12-15. Keep going." })).provider,
    );
    const { brief } = await ok(weekly());
    expect(brief.modelUsed).toBe(FALLBACK_MODEL_USED);
    expect(brief.contentMd).not.toContain("2026-12-15");
  });

  it.each([
    ["hanuiwon_visit", "en", "## Reflection", "_This brief summarizes logged observations only. It is not a diagnosis or treatment advice._"],
    ["obgyn_visit", "ko", "## 기록 돌아보기", "_이 요약은 기록된 관찰만 정리한 것으로, 진단이나 치료 조언이 아니에요._"],
  ] as const)(
    "PiiLeakError from prepareBrief (%s/%s) → composeFallbackBrief, no provider call, categories-only log",
    async (briefType, language, heading, disclaimer) => {
      const request = { briefType, lookbackDays: 30, language, dateTo: DAY };
      vi.mocked(generateBrief.prepareBrief).mockImplementationOnce(() => {
        throw new PiiLeakError(["phone", "email"]);
      });
      const { provider, calls } = spyProvider();
      __setLlmProviderForTests(provider);

      const { brief, cached } = await ok(clinic(request));

      expect(cached).toBe(false);
      expect(calls).toHaveLength(0);
      expect(brief.modelUsed).toBe(FALLBACK_MODEL_USED);
      const stats = brief.computedStats;
      expect(brief.contentMd).toBe(
        generateBrief.composeFallbackBrief({ kind: briefType, language, lookbackDays: 30, stats }),
      );
      const header = generateBrief.renderClinicHeaderMd(stats, briefType, language, 30);
      expect(brief.contentMd.startsWith(`${header}\n\n${heading}\n\n`)).toBe(true);
      expect(brief.contentMd).toContain(heading);
      expect(brief.contentMd).toContain(generateBrief.fallbackNarrative(briefType, language, stats));
      expect(brief.contentMd.endsWith(disclaimer)).toBe(true);
      expect(await digestOf(brief.id)).toBeNull();
      const logged = warn.mock.calls.map((args) => args.join(" ")).join("\n");
      expect(logged).toContain("phone, email");

      // Same layout as runBrief's own fallback for the same window (provider failure).
      __setLlmProviderForTests(spyProvider(() => Promise.reject(new Error("HTTP 500"))).provider);
      const providerFallback = await ok(clinic({ ...request, forceRegenerate: true }));
      expect(providerFallback.brief.modelUsed).toBe(FALLBACK_MODEL_USED);
      expect(providerFallback.brief.contentMd).toBe(brief.contentMd);

      // Neither fallback row is ever reused.
      __setLlmProviderForTests(null);
      const next = await ok(clinic(request));
      expect(next.cached).toBe(false);
      expect(next.brief.modelUsed).toBe(MOCK_MODEL_USED);
    },
  );

  it("PiiLeakError on the weekly brief → composeFallbackBrief (template narrative only)", async () => {
    vi.mocked(generateBrief.prepareBrief).mockImplementationOnce(() => {
      throw new PiiLeakError(["email"]);
    });
    const { brief } = await ok(weekly());
    expect(brief.modelUsed).toBe(FALLBACK_MODEL_USED);
    expect(brief.contentMd).toBe(
      generateBrief.composeFallbackBrief({
        kind: "weekly_reflection",
        language: "en",
        lookbackDays: 7,
        stats: brief.computedStats,
      }),
    );
  });

  it("other prepareBrief errors are not swallowed: 500 ApiError", async () => {
    vi.mocked(generateBrief.prepareBrief).mockImplementationOnce(() => {
      throw new TypeError("boom");
    });
    await expectApiError(await weekly(), 500, "internal_error");
  });
});

describe("POST /api/briefs/clinic", () => {
  it.each([
    ["hanuiwon_visit", "en"],
    ["hanuiwon_visit", "ko"],
    ["obgyn_visit", "en"],
    ["obgyn_visit", "ko"],
  ] as const)("%s/%s: deterministic header from WindowStats, then the narrative", async (briefType, language) => {
    const { brief, cached } = await ok(clinic({ briefType, lookbackDays: 60, language, dateTo: DAY }));
    expect(cached).toBe(false);
    expect(brief).toMatchObject({ briefType, language, dateFrom: "2026-10-03", dateTo: DAY });
    expect(brief.computedStats.daysWithoutNaturalBleed).toBe(60);
    const header = generateBrief.renderClinicHeaderMd(brief.computedStats, briefType, language, 60);
    expect(brief.contentMd.startsWith(`${header}\n\n`)).toBe(true);
    expect(brief.contentMd.length).toBeGreaterThan(header.length + 10);
    expect(brief.modelUsed).toBe(MOCK_MODEL_USED);
  });

  it("lookbackDays and briefType are part of the cache key", async () => {
    expect((await ok(clinic(OBGYN_30))).cached).toBe(false);
    const sixty = await ok(clinic({ ...OBGYN_30, lookbackDays: 60 }));
    expect(sixty.cached).toBe(false);
    expect(sixty.brief.dateFrom).toBe("2026-10-03");
    expect((await ok(clinic({ ...OBGYN_30, briefType: "hanuiwon_visit" }))).cached).toBe(false);
    expect((await ok(clinic(OBGYN_30))).cached).toBe(true);
    expect((await ok(clinic({ ...OBGYN_30, lookbackDays: 60 }))).cached).toBe(true);
    expect(await rowCount("generated_briefs", USER)).toBe(3);
  });

  it("the weekly and clinic caches never cross", async () => {
    await ok(weekly());
    expect((await ok(clinic(OBGYN_30))).cached).toBe(false);
  });

  it.each(["en", "ko"] as const)(
    "suppressed count (active pill regimen, %s): brief works; no 'Day null', 'N/A' or blank count",
    async (language) => {
      await resetDb();
      await insertRegimen(USER, {
        type: "western_med",
        label: "Pill",
        startedAt: "2026-06-01",
        endedAt: null,
        isBaselinePillStop: true,
      });
      await insertLog(USER, "2026-11-30", { hanYakDoses: 1, rawNote: "피곤함" });

      for (const briefType of ["obgyn_visit", "hanuiwon_visit"] as const) {
        const { brief } = await ok(clinic({ briefType, lookbackDays: 30, language, dateTo: DAY }));
        expect(brief.computedStats.daysWithoutNaturalBleed).toBeNull();
        expect(brief.computedStats.countSuppressedReason).toBe("active_pill_regimen");
        expect(brief.contentMd).not.toMatch(/Day\s*null/i);
        expect(brief.contentMd).not.toMatch(/\bnull\b|\bundefined\b|N\/A/);
        expect(brief.contentMd).not.toMatch(/\|[ \t]*\|/);
        const paused = language === "en" ? "Count paused while the pill regimen is active" : "피임약 복용 중";
        expect(brief.contentMd).toContain(paused);
      }
      const weeklyBrief = await ok(weekly({ dateTo: DAY, language }));
      expect(weeklyBrief.brief.computedStats.countSuppressedReason).toBe("active_pill_regimen");
      expect(weeklyBrief.brief.contentMd).not.toMatch(/Day\s*null|\bnull\b|N\/A/);
    },
  );

  it("an empty window (no logs at all) still produces a brief", async () => {
    await resetDb();
    const { brief } = await ok(clinic(OBGYN_30));
    expect(brief.computedStats.daysLogged).toBe(0);
    expect(brief.contentMd).not.toMatch(/Day\s*null|\bnull\b|N\/A/);
  });
});

describe("brief payloads never carry PII", () => {
  it("no clinic name, UUID, user id, phone or email reaches the provider", async () => {
    const clinicName = "경희솔한의원";
    const regimenId = await insertRegimen(USER, {
      type: "han_yak",
      label: "Spring batch",
      clinicName,
      startedAt: "2026-11-20",
    });
    await getPool().query("DELETE FROM daily_logs WHERE user_id = $1 AND log_date IN ('2026-11-29', '2026-11-30')", [USER]);
    await insertLog(USER, "2026-11-29", { rawNote: `${clinicName} 원장님 상담, 010-2222-3333 연락 ${regimenId}` });
    await insertLog(USER, "2026-11-30", { rawNote: "emailed results to jin.lee@example.com, call 02-555-1234" });

    const { provider, calls } = spyProvider();
    __setLlmProviderForTests(provider);
    await ok(weekly());
    await ok(clinic(OBGYN_30));
    await ok(clinic({ ...OBGYN_30, briefType: "hanuiwon_visit" }));

    expect(calls.map((c) => c.task)).toEqual(["weekly_brief", "clinic_brief", "clinic_brief"]);
    for (const call of calls) {
      const sent = `${call.system}\n${call.payload.json}`;
      expect(sent).not.toContain(clinicName);
      expect(sent).not.toContain("경희솔");
      expect(sent).not.toContain(regimenId);
      expect(sent).not.toContain(USER);
      expect(sent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      expect(sent).not.toMatch(/\d{2,3}-\d{3,4}-\d{4}/);
      expect(sent).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
      // Snippets are present (sanitized), so the check is not vacuous.
      expect(call.payload.json).toContain("noteSnippets");
    }
  });
});

describe("validation and auth", () => {
  it.each([
    ["weekly: unknown key", () => weekly({ dateTo: DAY, userId: USER })],
    ["weekly: bad dateTo", () => weekly({ dateTo: "2026-02-30" })],
    ["weekly: bad language", () => weekly({ language: "fr" })],
    ["weekly: forceRegenerate not boolean", () => weekly({ forceRegenerate: "yes" })],
    ["clinic: missing briefType", () => clinic({ lookbackDays: 30, language: "en" })],
    ["clinic: weekly_reflection is not a clinic type", () => clinic({ ...OBGYN_30, briefType: "weekly_reflection" })],
    ["clinic: lookbackDays 45", () => clinic({ ...OBGYN_30, lookbackDays: 45 })],
    ["clinic: missing language", () => clinic({ briefType: "obgyn_visit", lookbackDays: 30 })],
  ])("%s → 400, nothing stored", async (_name, call) => {
    await expectApiError(await call(), 400, "validation_error");
    expect(await rowCount("generated_briefs", USER)).toBe(0);
  });

  it("bearer is refused on both brief routes (cookie only)", async () => {
    await expectApiError(
      await weeklyRoute(bearerRequest("/api/briefs/weekly", { method: "POST", json: { dateTo: DAY } })),
      401,
      "unauthorized",
    );
    await expectApiError(
      await clinicRoute(bearerRequest("/api/briefs/clinic", { method: "POST", json: OBGYN_30 })),
      401,
      "unauthorized",
    );
    expect(await rowCount("generated_briefs", USER)).toBe(0);
  });
});
