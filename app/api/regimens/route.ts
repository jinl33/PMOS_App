import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/session";
import { RegimenCreateSchema, type RegimenResponse, type RegimensResponse } from "@/lib/domain/types";
import { createRegimen, listRegimens } from "@/lib/server/repo";
import { jsonOk, parseJsonBody, withApiErrors } from "../_lib/http";

/** GET /api/regimens — cookie only. Ordered by startedAt, then createdAt. */
export const GET = withApiErrors("regimens", async (request: NextRequest) => {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;
  return jsonOk<RegimensResponse>({ regimens: await listRegimens(auth.userId) });
});

/** POST /api/regimens — cookie only (same-origin). 201 with the created regimen. */
export const POST = withApiErrors("regimens", async (request: NextRequest) => {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, RegimenCreateSchema);
  if (!body.ok) return body.response;

  const regimen = await createRegimen(auth.userId, body.data);
  return jsonOk<RegimenResponse>({ regimen }, { status: 201 });
});
