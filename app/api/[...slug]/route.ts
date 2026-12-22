import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/session";
import { jsonError, withApiErrors } from "../_lib/http";

/**
 * Catch-all for unknown /api/* paths: auth first (cookie; 401 otherwise, and
 * the same-origin check for writes), then a JSON 404 ApiError instead of the
 * HTML not-found page. Known routes always win over this dynamic segment.
 */
const notFound = withApiErrors("api/[...slug]", async (request: NextRequest) => {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;
  return jsonError("not_found", "Not found", 404);
});

export const GET = notFound;
export const HEAD = notFound;
export const POST = notFound;
export const PUT = notFound;
export const PATCH = notFound;
export const DELETE = notFound;
export const OPTIONS = notFound;
