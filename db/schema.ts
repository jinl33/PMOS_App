/**
 * Drizzle table definitions mirroring db/migrations/*.sql.
 *
 * The SQL files are the source of truth; this file only types the query
 * builder. Never generate migrations from it. Nullability and defaults match
 * the SQL exactly, including two nullable columns that have defaults:
 * `regimens.focus_tags` and `regimens.is_baseline_pill_stop`.
 *
 * Column modes:
 * - DATE → `mode: "string"` ("YYYY-MM-DD"); never a JS Date (off-by-one risk).
 * - TIMESTAMPTZ → `mode: "date"` (JS Date; serialize with toISOString()).
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  BRIEF_TYPES,
  CYCLE_SIGNALS,
  LANGUAGES,
  REGIMEN_TYPES,
  type BodySignals,
  type ParsedNote,
  type WindowStats,
} from "../lib/domain/types";

const createdAt = () => timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow();

/** 1. Temporal treatment eras (한약 batches, discontinued pills, supplements, acupuncture). */
export const regimens = pgTable(
  "regimens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    type: text("type", { enum: REGIMEN_TYPES }).notNull(),
    label: text("label").notNull(),
    clinicName: text("clinic_name"),
    focusTags: text("focus_tags").array().default(sql`'{}'`),
    startedAt: date("started_at", { mode: "string" }).notNull(),
    endedAt: date("ended_at", { mode: "string" }),
    isBaselinePillStop: boolean("is_baseline_pill_stop").default(false),
    notes: text("notes"),
    createdAt: createdAt(),
  },
  (t) => [
    check("regimens_type_check", sql`${t.type} IN ('han_yak', 'western_med', 'supplement', 'acupuncture')`),
    index("idx_regimens_user_dates").on(t.userId, t.startedAt.desc()),
  ],
);

/** 2. Cycle-agnostic daily logs: one row per user per local calendar date. */
export const dailyLogs = pgTable(
  "daily_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    logDate: date("log_date", { mode: "string" }).notNull(),
    hanYakDoses: smallint("han_yak_doses"),
    cycleSignal: text("cycle_signal", { enum: CYCLE_SIGNALS }).notNull().default("none"),
    energyLevel: smallint("energy_level"),
    bodySignals: jsonb("body_signals").$type<BodySignals>().notNull().default(sql`'{}'::jsonb`),
    supplementsTaken: text("supplements_taken").array().notNull().default(sql`'{}'`),
    rawNote: text("raw_note"),
    llmParsedJson: jsonb("llm_parsed_json").$type<ParsedNote>(),
    userVerified: boolean("user_verified").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [
    check("daily_logs_han_yak_doses_check", sql`${t.hanYakDoses} BETWEEN 0 AND 3`),
    check(
      "daily_logs_cycle_signal_check",
      sql`${t.cycleSignal} IN ('none', 'spotting', 'cramps', 'withdrawal_bleed', 'natural_period')`,
    ),
    check("daily_logs_energy_level_check", sql`${t.energyLevel} BETWEEN 1 AND 3`),
    unique("daily_logs_user_id_log_date_key").on(t.userId, t.logDate),
    index("idx_daily_logs_user_date").on(t.userId, t.logDate.desc()),
  ],
);

/** 3. Cached LLM weekly reflections and clinician visit briefs. */
export const generatedBriefs = pgTable(
  "generated_briefs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    briefType: text("brief_type", { enum: BRIEF_TYPES }).notNull(),
    language: text("language", { enum: LANGUAGES }).notNull().default("ko"),
    dateFrom: date("date_from", { mode: "string" }).notNull(),
    dateTo: date("date_to", { mode: "string" }).notNull(),
    computedStats: jsonb("computed_stats").$type<WindowStats>().notNull(),
    contentMd: text("content_md").notNull(),
    modelUsed: text("model_used").notNull(),
    createdAt: createdAt(),
    /** 002_brief_input_digest.sql: sha256 cache digest (SPEC §5.2); null rows are never reused. */
    inputDigest: text("input_digest"),
  },
  (t) => [
    check(
      "generated_briefs_brief_type_check",
      sql`${t.briefType} IN ('weekly_reflection', 'hanuiwon_visit', 'obgyn_visit')`,
    ),
    check("generated_briefs_language_check", sql`${t.language} IN ('ko', 'en')`),
    index("idx_briefs_user_type").on(t.userId, t.briefType, t.createdAt.desc()),
  ],
);

/** 4. Optional PWA Web Push subscriptions (single gentle evening nudge). */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    endpoint: text("endpoint").notNull().unique("push_subscriptions_endpoint_key"),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    reminderHour: smallint("reminder_hour").notNull().default(21),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [check("push_subscriptions_reminder_hour_check", sql`${t.reminderHour} BETWEEN 0 AND 23`)],
);

export type RegimenRow = typeof regimens.$inferSelect;
export type NewRegimenRow = typeof regimens.$inferInsert;
export type DailyLogRow = typeof dailyLogs.$inferSelect;
export type NewDailyLogRow = typeof dailyLogs.$inferInsert;
export type GeneratedBriefRow = typeof generatedBriefs.$inferSelect;
export type NewGeneratedBriefRow = typeof generatedBriefs.$inferInsert;
export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;
export type NewPushSubscriptionRow = typeof pushSubscriptions.$inferInsert;
