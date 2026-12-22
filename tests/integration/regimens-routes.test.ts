import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as listRoute, POST as createRoute } from "@/app/api/regimens/route";
import { PATCH as patchRoute } from "@/app/api/regimens/[id]/route";
import { closePool, getPool } from "@/db";
import { RegimenResponseSchema, RegimenSchema, RegimensResponseSchema, type Regimen } from "@/lib/domain/types";
import {
  cookieRequest,
  ctx,
  expectApiError,
  insertRegimen,
  OTHER_USER,
  resetDb,
  rowCount,
  stubIntegrationEnv,
  USER,
} from "./helpers";

beforeEach(async () => {
  stubIntegrationEnv();
  await resetDb();
});
afterEach(() => {
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await closePool();
});

async function create(json: unknown): Promise<Response> {
  return createRoute(await cookieRequest("/api/regimens", { method: "POST", json }));
}

async function createOk(json: unknown): Promise<Regimen> {
  const res = await create(json);
  expect(res.status).toBe(201);
  expect(res.headers.get("cache-control")).toBe("no-store");
  return RegimenResponseSchema.parse(await res.json()).regimen;
}

async function patch(id: string, json: unknown): Promise<Response> {
  return patchRoute(await cookieRequest(`/api/regimens/${id}`, { method: "PATCH", json }), ctx({ id }));
}

describe("POST /api/regimens", () => {
  it("creates a regimen with defaults (focusTags [], isBaselinePillStop false, nulls)", async () => {
    const regimen = await createOk({ type: "han_yak", label: "한약 Batch #3", startedAt: "2026-12-01" });
    expect(RegimenSchema.safeParse(regimen).success).toBe(true);
    expect(regimen).toMatchObject({
      type: "han_yak",
      label: "한약 Batch #3",
      clinicName: null,
      focusTags: [],
      startedAt: "2026-12-01",
      endedAt: null,
      isBaselinePillStop: false,
      notes: null,
    });
    const { rows } = await getPool().query("SELECT user_id FROM regimens WHERE id = $1", [regimen.id]);
    expect(rows[0].user_id).toBe(USER);
  });

  it("creates a stopped-pill regimen with all fields", async () => {
    const regimen = await createOk({
      type: "western_med",
      label: "Oral Contraceptive (Stopped)",
      clinicName: "Some clinic",
      focusTags: ["baseline"],
      startedAt: "2025-01-01",
      endedAt: "2026-10-02",
      isBaselinePillStop: true,
      notes: "stopped",
    });
    expect(regimen).toMatchObject({ isBaselinePillStop: true, endedAt: "2026-10-02", focusTags: ["baseline"] });
  });

  it.each([
    ["pill stop on han_yak", { type: "han_yak", label: "x", startedAt: "2026-01-01", isBaselinePillStop: true }],
    ["endedAt before startedAt", { type: "han_yak", label: "x", startedAt: "2026-02-01", endedAt: "2026-01-31" }],
    ["unknown type", { type: "vitamin", label: "x", startedAt: "2026-01-01" }],
    ["blank label", { type: "han_yak", label: "  ", startedAt: "2026-01-01" }],
    ["userId smuggled in", { type: "han_yak", label: "x", startedAt: "2026-01-01", userId: OTHER_USER }],
  ])("rejects %s with 400", async (_label, json) => {
    await expectApiError(await create(json), 400, "validation_error");
    expect(await rowCount("regimens", USER)).toBe(0);
  });
});

describe("GET /api/regimens", () => {
  it("lists only the user's regimens, by startedAt; nullable SQL columns coalesce to [] / false", async () => {
    await insertRegimen(USER, { label: "B", startedAt: "2026-06-01" });
    await insertRegimen(USER, { label: "A", startedAt: "2026-01-01", focusTags: null, isBaselinePillStop: null });
    await insertRegimen(OTHER_USER, { label: "Other", startedAt: "2025-01-01" });

    const res = await listRoute(await cookieRequest("/api/regimens"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { regimens } = RegimensResponseSchema.parse(await res.json());
    expect(regimens.map((r) => r.label)).toEqual(["A", "B"]);
    expect(regimens[0]).toMatchObject({ focusTags: [], isBaselinePillStop: false });
  });
});

describe("PATCH /api/regimens/:id", () => {
  it("closes a batch by setting endedAt; absent fields stay unchanged", async () => {
    const created = await createOk({ type: "han_yak", label: "Batch", focusTags: ["warmth"], startedAt: "2026-11-01" });
    const res = await patch(created.id, { endedAt: "2026-11-30" });
    expect(res.status).toBe(200);
    const { regimen } = RegimenResponseSchema.parse(await res.json());
    expect(regimen).toEqual({ ...created, endedAt: "2026-11-30" });
  });

  it("null clears nullable fields; focusTags replaces", async () => {
    const created = await createOk({
      type: "han_yak",
      label: "Batch",
      clinicName: "Clinic",
      notes: "n",
      focusTags: ["a"],
      startedAt: "2026-11-01",
      endedAt: "2026-11-30",
    });
    const res = await patch(created.id, { clinicName: null, notes: null, endedAt: null, focusTags: ["b", "c"] });
    expect(res.status).toBe(200);
    const { regimen } = RegimenResponseSchema.parse(await res.json());
    expect(regimen).toMatchObject({ clinicName: null, notes: null, endedAt: null, focusTags: ["b", "c"] });
  });

  it("marks a western_med regimen as the baseline pill stop", async () => {
    const created = await createOk({ type: "western_med", label: "Pill", startedAt: "2025-01-01" });
    const res = await patch(created.id, { isBaselinePillStop: true, endedAt: "2026-10-01" });
    expect(res.status).toBe(200);
    expect(RegimenResponseSchema.parse(await res.json()).regimen).toMatchObject({ isBaselinePillStop: true });
  });

  it("another user's regimen id → 404, and their row is untouched", async () => {
    const otherId = await insertRegimen(OTHER_USER, { label: "Theirs", startedAt: "2026-01-01" });
    await expectApiError(await patch(otherId, { label: "Mine now" }), 404, "not_found");
    const { rows } = await getPool().query("SELECT label FROM regimens WHERE id = $1", [otherId]);
    expect(rows[0].label).toBe("Theirs");
  });

  it("unknown id → 404", async () => {
    await expectApiError(await patch("3f2b8a52-7c1d-4e9a-9b6f-0a1b2c3d4e5f", { label: "x" }), 404, "not_found");
  });

  it("isBaselinePillStop: true on a han_yak regimen → 400", async () => {
    const created = await createOk({ type: "han_yak", label: "Batch", startedAt: "2026-11-01" });
    await expectApiError(await patch(created.id, { isBaselinePillStop: true }), 400, "validation_error");
    const { rows } = await getPool().query("SELECT is_baseline_pill_stop FROM regimens WHERE id = $1", [created.id]);
    expect(rows[0].is_baseline_pill_stop).toBe(false);
  });

  it("endedAt before the stored startedAt (merged) → 400; startedAt after the stored endedAt → 400", async () => {
    const created = await createOk({ type: "han_yak", label: "Batch", startedAt: "2026-11-10", endedAt: "2026-11-20" });
    await expectApiError(await patch(created.id, { endedAt: "2026-11-09" }), 400, "validation_error");
    await expectApiError(await patch(created.id, { startedAt: "2026-11-21" }), 400, "validation_error");
    await expectApiError(
      await patch(created.id, { startedAt: "2026-11-15", endedAt: "2026-11-14" }),
      400,
      "validation_error",
    );
    const { rows } = await getPool().query("SELECT started_at, ended_at FROM regimens WHERE id = $1", [created.id]);
    expect(rows[0]).toEqual({ started_at: "2026-11-10", ended_at: "2026-11-20" });
  });

  it.each([
    ["not a uuid", "abc"],
    ["DEFAULT_USER_ID-style non-RFC guid", "00000000-0000-0000-0000-000000000001"],
  ])("non-UUID id (%s) → 400", async (_label, id) => {
    await expectApiError(await patch(id, { label: "x" }), 400, "validation_error");
  });

  it("empty or unknown-field patch → 400", async () => {
    const created = await createOk({ type: "han_yak", label: "Batch", startedAt: "2026-11-01" });
    await expectApiError(await patch(created.id, {}), 400, "validation_error");
    await expectApiError(await patch(created.id, { type: "western_med" }), 400, "validation_error");
  });
});
