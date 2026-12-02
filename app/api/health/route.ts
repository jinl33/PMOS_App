import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { getPool } from "@/db";
import type { HealthResponse } from "@/lib/domain/types";
import { jsonOk } from "../_lib/http";

/** GET /api/health — public liveness + DB check. Never leaks error details. */
export async function GET() {
  // Reads no request data, so opt out of build-time prerendering (cacheComponents).
  await connection();
  try {
    await getPool().query("SELECT 1");
    return jsonOk<HealthResponse>({ ok: true, db: "up" });
  } catch (err) {
    unstable_rethrow(err);
    console.error(`[health] database check failed: ${err instanceof Error ? err.message : "unknown error"}`);
    return jsonOk<HealthResponse>({ ok: false, db: "down" }, { status: 503 });
  }
}
