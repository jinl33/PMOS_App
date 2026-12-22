/**
 * push_subscriptions repository. Stores subscriptions only; nothing here sends
 * a push (M4). Keys are never returned by any API, including export.
 */
import { eq, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { getDb } from "@/db";
import { pushSubscriptions } from "@/db/schema";
import type { PushSubscribeRequest } from "@/lib/domain/types";
import { repoFail, repoOk, type RepoResult } from "./result";

export const DEFAULT_REMINDER_HOUR = 21;

/**
 * Upsert by endpoint in one statement:
 * - new endpoint → insert (reminder_hour = reminderHour ?? 21, enabled).
 * - endpoint already owned by this user → refresh keys, re-enable, and set
 *   reminder_hour only when one was sent (an omitted hour keeps the stored one).
 * - endpoint owned by a different user → conflict (the row is left untouched).
 */
export async function upsertPushSubscription(
  userId: string,
  subscription: PushSubscribeRequest["subscription"],
  reminderHour?: number,
): Promise<RepoResult<void>> {
  const set: PgUpdateSetSource<typeof pushSubscriptions> = {
    p256dh: sql`excluded.p256dh`,
    auth: sql`excluded.auth`,
    enabled: true,
  };
  if (reminderHour !== undefined) set.reminderHour = sql`excluded.reminder_hour`;

  const rows = await getDb()
    .insert(pushSubscriptions)
    .values({
      userId,
      endpoint: subscription.endpoint,
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth,
      reminderHour: reminderHour ?? DEFAULT_REMINDER_HOUR,
      enabled: true,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set,
      setWhere: eq(pushSubscriptions.userId, userId),
    })
    .returning({ id: pushSubscriptions.id });

  if (rows.length === 0) return repoFail("conflict", "This push endpoint is registered to another account");
  return repoOk(undefined);
}
