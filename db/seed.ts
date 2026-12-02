/**
 * Reset DEFAULT_USER_ID's data to a deterministic scenario.
 *
 *   npm run db:seed                                  # transition-60 (Day 60)
 *   npm run db:seed -- --scenario=guardrail-92       # Day 92 (obgyn_check_nudge)
 *   npm run db:seed -- --allow-remote                # required for non-local hosts
 *
 * Safety: this DELETES the user's rows. It refuses any DATABASE_URL host other
 * than localhost / 127.0.0.1 / ::1 unless --allow-remote is passed, and the
 * check runs before any connection is opened.
 */
import { eq } from "drizzle-orm";
import type { AnchorType, IsoDate } from "../lib/domain/types";
import { todayInTimeZone } from "../lib/server/clock";
import { diffDays } from "../lib/server/dates";
import { getAppEnv, getDbEnv } from "../lib/server/env";
import { closePool, getDatabaseHost, getPool, isLocalDatabaseHost, withTransaction } from "./index";
import { buildScenario, DEFAULT_SCENARIO, isScenarioName, SCENARIO_NAMES, type ScenarioName } from "./scenarios";
import { dailyLogs, generatedBriefs, pushSubscriptions, regimens } from "./schema";

class SeedAbort extends Error {}

function parseArgs(argv: readonly string[]): { scenario: ScenarioName; allowRemote: boolean } {
  let scenario: ScenarioName = DEFAULT_SCENARIO;
  let allowRemote = false;
  for (const arg of argv) {
    if (arg === "--allow-remote") {
      allowRemote = true;
    } else if (arg.startsWith("--scenario=")) {
      const value = arg.slice("--scenario=".length);
      if (!isScenarioName(value)) {
        throw new SeedAbort(`Unknown scenario "${value}". Expected one of: ${SCENARIO_NAMES.join(", ")}.`);
      }
      scenario = value;
    } else {
      throw new SeedAbort(`Unknown argument "${arg}". Usage: db:seed [--scenario=${SCENARIO_NAMES.join("|")}] [--allow-remote]`);
    }
  }
  return { scenario, allowRemote };
}

const ANCHOR_PRIORITY: Record<Exclude<AnchorType, "tracking_start">, number> = {
  natural_period: 0,
  withdrawal_bleed: 1,
  pill_stop: 2,
};

/** Expected anchor straight from SQL (most recent candidate <= today, SPEC §4.1 tie-break). */
async function queryExpectedAnchor(userId: string, today: IsoDate) {
  const { rows } = await getPool().query<{
    pill_stop: string | null;
    natural_period: string | null;
    withdrawal_bleed: string | null;
  }>(
    `SELECT
       (SELECT max(ended_at) FROM regimens
         WHERE user_id = $1 AND is_baseline_pill_stop AND ended_at <= $2::date) AS pill_stop,
       (SELECT max(log_date) FROM daily_logs
         WHERE user_id = $1 AND cycle_signal = 'natural_period' AND log_date <= $2::date) AS natural_period,
       (SELECT max(log_date) FROM daily_logs
         WHERE user_id = $1 AND cycle_signal = 'withdrawal_bleed' AND log_date <= $2::date) AS withdrawal_bleed`,
    [userId, today],
  );
  const row = rows[0];
  const candidates = (Object.keys(ANCHOR_PRIORITY) as Array<keyof typeof ANCHOR_PRIORITY>)
    .map((type) => ({ type, date: row[type] }))
    .filter((c): c is { type: keyof typeof ANCHOR_PRIORITY; date: string } => c.date !== null)
    .sort((a, b) => (a.date === b.date ? ANCHOR_PRIORITY[a.type] - ANCHOR_PRIORITY[b.type] : a.date < b.date ? 1 : -1));
  const anchor = candidates[0];
  return anchor ? { type: anchor.type, date: anchor.date, day: diffDays(today, anchor.date) } : null;
}

async function countRows(userId: string) {
  const { rows } = await getPool().query<Record<"regimens" | "daily_logs" | "generated_briefs" | "push_subscriptions", number>>(
    `SELECT
       (SELECT count(*) FROM regimens WHERE user_id = $1)::int           AS regimens,
       (SELECT count(*) FROM daily_logs WHERE user_id = $1)::int         AS daily_logs,
       (SELECT count(*) FROM generated_briefs WHERE user_id = $1)::int   AS generated_briefs,
       (SELECT count(*) FROM push_subscriptions WHERE user_id = $1)::int AS push_subscriptions`,
    [userId],
  );
  return rows[0];
}

async function seed(): Promise<void> {
  const { scenario: scenarioName, allowRemote } = parseArgs(process.argv.slice(2));

  // Safety guard first: decide before any connection exists.
  const { DATABASE_URL } = getDbEnv();
  const host = getDatabaseHost(DATABASE_URL);
  if (!isLocalDatabaseHost(host) && !allowRemote) {
    throw new SeedAbort(
      `Refusing to seed: database host "${host ?? "(unparseable)"}" is not localhost, 127.0.0.1, or ::1. ` +
        `The seed deletes all rows for DEFAULT_USER_ID. Pass --allow-remote if you really mean it.`,
    );
  }

  const { DEFAULT_USER_ID: userId, APP_TIMEZONE: timeZone } = getAppEnv();
  const today = todayInTimeZone(timeZone);
  const scenario = buildScenario(scenarioName, today);

  await withTransaction(async (tx) => {
    await tx.delete(generatedBriefs).where(eq(generatedBriefs.userId, userId));
    await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
    await tx.delete(dailyLogs).where(eq(dailyLogs.userId, userId));
    await tx.delete(regimens).where(eq(regimens.userId, userId));
    await tx.insert(regimens).values(scenario.regimens.map((r) => ({ ...r, userId })));
    await tx.insert(dailyLogs).values(
      scenario.logs.map((log) => ({ ...log, userId, userVerified: true, llmParsedJson: null })),
    );
  });

  const counts = await countRows(userId);
  const anchor = await queryExpectedAnchor(userId, today);

  console.log(`Seeded scenario: ${scenario.name}${allowRemote ? " (--allow-remote)" : ""}`);
  console.log(`today (${timeZone}): ${today}`);
  console.log(
    `rows: regimens=${counts.regimens} daily_logs=${counts.daily_logs} ` +
      `generated_briefs=${counts.generated_briefs} push_subscriptions=${counts.push_subscriptions}`,
  );
  console.log(
    `logs: ${scenario.firstLogDate} .. ${scenario.lastLogDate} ` +
      `(${counts.daily_logs}/${diffDays(today, scenario.firstLogDate)} days logged; today left empty)`,
  );
  if (!anchor) {
    throw new Error("No anchor candidate found after seeding");
  }
  console.log(`expected anchor: ${anchor.type} ${anchor.date} -> Day ${anchor.day}`);
  const expected = scenario.expectedAnchor;
  if (anchor.type !== expected.type || anchor.date !== expected.date || anchor.day !== expected.day) {
    throw new Error(`Anchor mismatch: expected ${expected.type} ${expected.date} (Day ${expected.day})`);
  }
}

async function main(): Promise<void> {
  try {
    await seed();
  } catch (err) {
    console.error(`db:seed failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  } finally {
    await closePool().catch(() => undefined);
  }
}

void main();
