CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Temporal Treatment Eras (한약 batches, discontinued pills, optional supplements, acupuncture)
CREATE TABLE regimens (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL,
    type            TEXT NOT NULL CHECK (type IN ('han_yak', 'western_med', 'supplement', 'acupuncture')),
    label           TEXT NOT NULL,            -- e.g., "한약 Batch #1", "Oral Contraceptive (Stopped)"
    clinic_name     TEXT,                     -- Optional; ALWAYS scrubbed before LLM calls
    focus_tags      TEXT[] DEFAULT '{}',      -- e.g., ARRAY['circulation', 'warmth', 'digestion']
    started_at      DATE NOT NULL,
    ended_at        DATE,                     -- NULL = currently active
    is_baseline_pill_stop BOOLEAN DEFAULT FALSE, -- Marks the pill discontinuation anchor if applicable
    notes           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_regimens_user_dates ON regimens (user_id, started_at DESC);

-- 2. Cycle-Agnostic Daily Logs (One row per user per local calendar date)
CREATE TABLE daily_logs (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             UUID NOT NULL,
    log_date            DATE NOT NULL,
    -- Core 5-second check-in fields
    han_yak_doses       SMALLINT CHECK (han_yak_doses BETWEEN 0 AND 3), -- 0=none, 1=one pouch, 2=both (full day), 3=allowed max (e.g., extra Shortcut tap)
    cycle_signal        TEXT NOT NULL DEFAULT 'none'
                        CHECK (cycle_signal IN ('none', 'spotting', 'cramps', 'withdrawal_bleed', 'natural_period')),
    energy_level        SMALLINT CHECK (energy_level BETWEEN 1 AND 3),  -- 1=low, 2=steady, 3=good
    -- Dual Western/Eastern constitutional markers (flexible JSONB for low friction)
    -- Expected keys: cold_hands_feet (bool), lower_abdomen_cold (bool),
    --                digestion ('poor'|'ok'|'good'), sleep ('poor'|'ok'|'good'),
    --                bloating (bool), pelvic_twinge (bool), acne_flare (bool), mood (text)
    body_signals        JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- Optional supplements logged ONLY on days taken
    supplements_taken   TEXT[] NOT NULL DEFAULT '{}',
    -- Free-text note & LLM extraction audit trail
    raw_note            TEXT,
    llm_parsed_json     JSONB,
    user_verified       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, log_date)
);

CREATE INDEX idx_daily_logs_user_date ON daily_logs (user_id, log_date DESC);

-- 3. Cached LLM Weekly Reflections & Clinician Visit Briefs
CREATE TABLE generated_briefs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL,
    brief_type      TEXT NOT NULL CHECK (brief_type IN ('weekly_reflection', 'hanuiwon_visit', 'obgyn_visit')),
    language        TEXT NOT NULL DEFAULT 'ko' CHECK (language IN ('ko', 'en')), -- part of the cache key
    date_from       DATE NOT NULL,
    date_to         DATE NOT NULL,
    computed_stats  JSONB NOT NULL,           -- Deterministic TypeScript stats snapshot
    content_md      TEXT NOT NULL,
    model_used      TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_briefs_user_type ON generated_briefs (user_id, brief_type, created_at DESC);

-- 4. Optional PWA Web Push Subscriptions (Single Gentle Evening Nudge)
CREATE TABLE push_subscriptions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL,
    endpoint        TEXT NOT NULL UNIQUE,
    p256dh          TEXT NOT NULL,
    auth            TEXT NOT NULL,
    reminder_hour   SMALLINT NOT NULL DEFAULT 21 CHECK (reminder_hour BETWEEN 0 AND 23),
    enabled         BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
