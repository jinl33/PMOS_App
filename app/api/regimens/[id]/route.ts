import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/session";
import { RegimenIdParamSchema, RegimenPatchSchema, type RegimenResponse } from "@/lib/domain/types";
import { patchRegimen } from "@/lib/server/repo";
import { jsonErrorFor, jsonOk, parseInput, parseJsonBody, withApiErrors } from "../../_lib/http";

type Context = { params: Promise<{ id: string }> };

/**
 * PATCH /api/regimens/:id — cookie only (same-origin). Partial update.
 * Non-UUID id → 400; unknown or another user's id → 404; merged-state rule
 * violations (endedAt < startedAt, pill stop on non-western_med) → 400.
 */
export const PATCH = withApiErrors("regimens/[id]", async (request: NextRequest, context: Context) => {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;

  const params = parseInput(await context.params, RegimenIdParamSchema, "path");
  if (!params.ok) return params.response;
  const body = await parseJsonBody(request, RegimenPatchSchema);
  if (!body.ok) return body.response;

  const result = await patchRegimen(auth.userId, params.data.id, body.data);
  if (!result.ok) return jsonErrorFor(result.code, result.message);
  return jsonOk<RegimenResponse>({ regimen: result.value });
});
