import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/session";
import { PushSubscribeRequestSchema, type OkResponse } from "@/lib/domain/types";
import { upsertPushSubscription } from "@/lib/server/repo";
import { jsonError, jsonErrorFor, jsonOk, parseJsonBody, withApiErrors } from "../../_lib/http";
import { checkPushEndpoint } from "../../_lib/pushEndpoint";

/**
 * POST /api/push/subscribe — cookie only (same-origin). Stores the Web Push
 * subscription and reminder hour (default 21). Never sends a push here.
 * Non-public endpoint hosts → 400; an endpoint owned by another user → 409.
 */
export const POST = withApiErrors("push/subscribe", async (request: NextRequest) => {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, PushSubscribeRequestSchema);
  if (!body.ok) return body.response;
  const endpoint = checkPushEndpoint(body.data.subscription.endpoint);
  if (!endpoint.ok) return jsonError("validation_error", `Invalid request: subscription.endpoint: ${endpoint.reason}`, 400);

  const result = await upsertPushSubscription(auth.userId, body.data.subscription, body.data.reminderHour);
  if (!result.ok) return jsonErrorFor(result.code, result.message);
  return jsonOk<OkResponse>({ ok: true });
});
