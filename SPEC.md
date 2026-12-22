# PMOS/PCOS Integrative Health Tracker — Master Prompt & Technical Specification 

## Coding Agent Directive: 
You are building a mobile-first Progressive Web App (PWA) for tracking PMOS/PCOS (Polyendocrine Metabolic Ovarian Syndrome / Polycystic Ovary Syndrome) during irregular or absent cycles, with first-class support for transitioning between Western care (e.g., discontinuing oral contraceptives) and Korean Eastern medicine (한의원 / 한약).

## Scope
Build V1 for a single user with ultra-low daily friction, lightweight LLM API usage, and deterministic clinical/privacy guardrails—while keeping the schema, auth boundaries, and service interfaces cleanly structured to scale to multi-user auth, computer vision (LH strip / 한약 pouch OCR), and hybrid RAG in V2 without rewriting the core data layer.

1. Product Philosophy & Non-Negotiable UX Rules
Cycle-Agnostic Architecture: Never assume a 28-to-35-day cycle and never make cycle_id a foreign key. Anchor all logs on calendar dates (log_date) and model medications/herbal batches as temporal intervals (regimens).

Zero-Guilt, Amenorrhea-Safe UI:

Never display red "Period is X days late!" warnings, pregnancy nags, or broken streak counters.

Display a calm, neutral header anchor instead (e.g., Day 42 · 한약 Batch #1).

Optional supplements only: Because regular supplement adherence is often inconsistent, do not show daily unchecked supplement checkboxes on the home screen. Tuck supplements into an optional + Supplement chip that is tapped only on days taken.

Under-10-Second Daily Check-In (Dual Input):

Tap Path (0 LLM calls): 4 oversized, mobile-friendly tap controls that save immediately; partial logs are completely valid.

Note Path (1 light LLM call): A single text/voice-dictation input supporting casual Korean, English, or mixed Konglish (e.g., "아침 한약만 먹음, 오후에 좀 피곤하고 아랫배가 살짝 찌릿함"). The UI confirms immediately while an async API extracts structured fields and lets the user adjust any parsed chip with one tap.

Deterministic Clinical Guardrails: Medical timing nudges and adherence calculations must run in plain TypeScript code, never delegated to LLM reasoning or arithmetic.

Non-Diagnostic Framing: Every AI-generated reflection or clinician brief summarizes logged observations only. It must never diagnose conditions, predict exact ovulation/bleed dates, or recommend changing herbal or prescription dosages.

2. Tech Stack & V1 → V2 Scaling Boundaries
Layer	V1 Implementation (Build Now)	V2 Scaling Path (Design For, Do Not Overbuild)
Frontend	Next.js (App Router, TypeScript, Tailwind CSS) mobile-first PWA (app/manifest.ts, Service Worker, optional Web Push)	Capacitor wrapper only if App Store / Apple HealthKit sync is later needed
Database	PostgreSQL 16: local Docker Postgres (docker-compose.yml) in dev, hosted Neon Postgres (DATABASE_URL with SSL) in production. Accessed through one `pg` Pool + Drizzle query builder in db/index.ts; schema changes only via hand-written SQL migrations (db/migrations/*.sql, applied by db/migrate.ts)	Every table includes user_id UUID NOT NULL so enabling a hosted auth provider + RLS requires zero schema rewrite
Authentication	Single-user passcode gate (APP_PASSCODE, minimum 8 characters recommended) issuing an HttpOnly, Secure (production), SameSite=Lax HMAC-signed session cookie (30 days). Optional Apple Shortcuts bearer token (SHORTCUT_API_TOKEN) accepted on three write routes only (see §6)	Swap proxy/session code to a hosted auth provider / OAuth while keeping getCurrentUserId() contract identical
AI / LLM Layer	Pluggable light-LLM client behind lib/ai/provider.ts: LLM_PROVIDER = "mock" | "gemini" | "ollama". Gemini (@google/genai, e.g., gemini-2.5-flash) uses JSON-schema Structured Outputs (application/json); Ollama uses /api/chat with a JSON schema in `format`; mock is deterministic and offline. All automated tests run with LLM_PROVIDER="mock"	Add FastAPI microservice for YOLOv8 LH-strip quantification, bilingual 한약 pouch/lab OCR, and pgvector guideline RAG
Testing	Vitest (unit tests for guardrails, stats, PII scrubber, API contracts) + Playwright (mobile viewport E2E)	CI/CD pipeline with LLM golden-set regression evals
3. Database Schema (PostgreSQL)
Create SQL migrations (e.g., db/migrations/001_init.sql) implementing these four tables. Keep column semantics clean and forward-compatible with V2 multi-modal tables (lab_results, cv_captures).

SQL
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
4. Deterministic Core Engines (Pure TypeScript — Must Run Outside LLM)
Implement these three modules in lib/domain/ with 100% unit-test coverage.

4.1 Amenorrhea & Anchor Counter (lib/domain/amenorrhea.ts)
Compute the user's current continuous timeline state from daily_logs and regimens:

Anchor date resolution (most-recent-event rule; all candidate dates must be <= today, later dates are ignored):

Collect up to three candidates:

- natural_period: latest daily_logs.log_date where cycle_signal = 'natural_period'.
- withdrawal_bleed: latest daily_logs.log_date where cycle_signal = 'withdrawal_bleed'.
- pill_stop: latest regimens.ended_at where is_baseline_pill_stop = TRUE.

The anchor is the candidate with the most recent calendar date. An older natural_period never overrides a more recent withdrawal_bleed or pill_stop. Tie-breaker when two candidates share the exact same date: natural_period > withdrawal_bleed > pill_stop.

Fallback (only if none of the three candidates exist): tracking_start = earliest recorded regimens.started_at or daily_logs.log_date (<= today). If no data exists at all, there is no anchor (state reports anchorType: null, daysWithoutNaturalBleed: null, guardrailLevel: 'none').

AmenorrheaState always preserves anchorType and anchorDate so the OB/GYN brief can state exactly which event the count starts from.

Active pill regimen (checked first; overrides the anchor rule): while any regimen with is_baseline_pill_stop = TRUE is still active on today (started_at <= today and ended_at is null or after today), the count is suppressed: anchorType, anchorDate and daysWithoutNaturalBleed are null, guardrailLevel is 'none', and countSuppressedReason is 'active_pill_regimen'. A pill regimen with ended_at = today is not active; it becomes the pill_stop anchor at Day 0. This prevents a "Day 400" count and the OB/GYN banner while the user is still taking the pill.

Day numbering: daysWithoutNaturalBleed = today − anchorDate in whole calendar days (the anchor day itself is Day 0). The Home header, the guardrail banner, and every brief show this same number. "today" is the client-provided date for UI requests, or the current date in APP_TIMEZONE for server-side defaults (e.g., /api/logs/quick).

Deterministic Clinical Guardrail Levels:

days_without_natural_bleed < 75 → guardrailLevel: 'none'

75 <= days_without_natural_bleed < 90 → guardrailLevel: 'soft_info' (Informational note in /briefs only: approaching 90 days without a natural bleed).

days_without_natural_bleed >= 90 → guardrailLevel: 'obgyn_check_nudge' (Calm, non-alarmist dismissible banner on Home & mandatory top callout on OB/GYN Brief: "It has been [N] days without a natural period. Alongside continuing your current 한약 care, medical guidelines recommend checking in with an OB/GYN for a quick uterine lining check.").

4.2 Deterministic Window Statistics (lib/domain/stats.ts)
Never let the LLM count days, compute averages, or calculate adherence rates. Compute a strict WindowStats JSON object in TypeScript for any [dateFrom, dateTo] range:

totalDaysInWindow, daysLogged

daysWithoutNaturalBleed, anchorType (natural_period | withdrawal_bleed | pill_stop | tracking_start)

hanYakAdherence: { daysWithAnyDose, daysWithFullTwoDoses, totalPouchesLogged }

energyDistribution: { low, steady, good }

cycleEvents: exact dates of any spotting, cramps, withdrawal_bleed, or natural_period

constitutionalTrends: split window into first half vs. second half to compute simple counts/deltas for cold_hands_feet, lower_abdomen_cold, digestion === 'good', sleep === 'good', bloating, pelvic_twinge

activeRegimens & regimenChanges within the window (with clinic_name omitted for LLM payloads)

4.3 Privacy & PII Scrubber (lib/ai/sanitize.ts)
Before any text is sent to an external LLM API:

Strip clinic_name, user names, phone numbers, email addresses, and Korean/US street addresses via regex + explicit field omission.

Never send user_id or database UUIDs to the LLM.

Convert raw notes to anonymized payloads containing only health observations.

5. Light LLM API Contracts & Prompt Specifications
All LLM calls go through lib/ai/provider.ts so the underlying model can be mocked in tests (LLM_PROVIDER=mock) or swapped cleanly. Use 3 lightweight endpoints total.

5.1 POST /api/parse-note — Bilingual Daily Note → Structured JSON
Input: { logDate: "YYYY-MM-DD", rawNote: string, existingLog?: PartialDailyLog }

Persistence order (never lose input): (1) in one transaction, upsert the day's row and append rawNote to raw_note, set updated_at; (2) call the LLM outside any transaction, with the "today so far" context built from the row as it was BEFORE step 1; (3) on success, in a second transaction re-read the row FOR UPDATE and merge the parsed fields onto that fresh row (han_yak via resolveHanYakDoses against the fresh stored value), set llm_parsed_json, user_verified = false, updated_at. On any LLM failure step 3 is skipped and the response is status 'fallback' with the calm message.

Note length: each submitted rawNote is at most 2000 characters (RAW_NOTE_MAX_CHARS). The stored day note may grow by appends up to 16000 characters (RAW_NOTE_STORED_MAX_CHARS, also the PUT /api/logs/:date rawNote cap). An append that would exceed 16000 is rejected with 400 validation before any write, so nothing is half-saved and the client still holds the text.

Behavior: Calls Gemini Structured Outputs (responseMimeType: "application/json", temperature: 0.1) using the strict schema below. Merges non-null extracted fields onto the day's daily_logs row without wiping manually tapped fields unless explicitly overridden, saves raw extraction to llm_parsed_json, sets user_verified = false, and returns the merged log so the UI can show lightweight confirmation chips.

Same-day context: before calling the LLM, the server builds a sanitized summary of the day's current state from the stored daily_logs row (source of truth; the client's existingLog is only a hint, and Shortcut bearer calls send none). At minimum it includes the current han_yak_doses and the existing raw_note (scrubbed by sanitize.ts), plus cycle_signal, energy_level, body_signals and supplements_taken when present. The context only helps the LLM classify the note; it never asks the LLM to do arithmetic.

한약 dose resolution (Option A — the LLM classifies, TypeScript computes; lib/domain/hanYak.ts resolveHanYakDoses):
- The LLM returns han_yak_count (the number of pouches the note mentions, any integer >= 0) and han_yak_scope: "day_total" (the note states the whole day's total) | "additional" (the note adds pouches on top of what was already logged) | null.
- day_total → han_yak_doses = clamp(han_yak_count, 0, 3).
- additional → han_yak_doses = Math.min(3, (stored ?? 0) + han_yak_count). A missing stored value counts as 0.
- Both null → keep stored. Mismatched pair (count without scope, or scope without count) → no-op that keeps stored, while every other parsed field still applies.
- An out-of-range, non-integer or otherwise invalid han_yak_count or han_yak_scope never rejects the extraction: the invalid member becomes null (so the pair is a no-op), and the rest of the note still merges. Clamping happens only in TypeScript.
- Examples: stored 1 + "저녁 한약도 먹음" → count 1, additional → 2. Stored 1 + "오늘 한약 두 번 다 먹음" → count 2, day_total → 2 (never 3). Stored 3 + "took another pouch" → additional → 3 (capped; the note is not dropped).

Strict JSON Schema for Structured Outputs:

JSON
{
  "type": "object",
  "properties": {
    "han_yak_count": { "type": "integer", "nullable": true, "minimum": 0 },
    "han_yak_scope": { "type": "string", "nullable": true, "enum": ["day_total", "additional"] },
    "cycle_signal": {
      "type": "string",
      "nullable": true,
      "enum": ["none", "spotting", "cramps", "withdrawal_bleed", "natural_period"]
    },
    "energy_level": { "type": "integer", "nullable": true, "minimum": 1, "maximum": 3 },
    "body_signals": {
      "type": "object",
      "properties": {
        "cold_hands_feet": { "type": "boolean", "nullable": true },
        "lower_abdomen_cold": { "type": "boolean", "nullable": true },
        "digestion": { "type": "string", "nullable": true, "enum": ["poor", "ok", "good"] },
        "sleep": { "type": "string", "nullable": true, "enum": ["poor", "ok", "good"] },
        "bloating": { "type": "boolean", "nullable": true },
        "pelvic_twinge": { "type": "boolean", "nullable": true },
        "acne_flare": { "type": "boolean", "nullable": true }
      }
    },
    "supplements_taken": {
      "type": "array",
      "items": { "type": "string" }
    },
    "confidence_note": { "type": "string", "nullable": true }
  },
  "required": ["body_signals", "supplements_taken"]
}
System Prompt (Exact Rules):

You parse casual Korean, English, or mixed daily health notes for a PMOS/PCOS patient taking 한약 (herbal medicine).

Extract only facts explicitly stated or unmistakably implied in the note. Set unmentioned fields to null (never guess).

You receive "Today so far" (what is already logged for this date) only as context. Never add, subtract, or total numbers yourself. For 한약, report how many pouches the note itself mentions in han_yak_count, and set han_yak_scope to "day_total" when the note states the whole day's amount ("only", "both", "none today", "두 번 다", "만") or "additional" when it adds to what was already taken ("too", "also", "another", "도", "더"). If the note does not mention 한약, set both to null.

Mapping hints:

"아침 한약만 먹음" → han_yak_count: 1, han_yak_scope: "day_total"; "한약 두 번 다 먹음" → 2, "day_total"; "오늘 한약 못 먹음" → 0, "day_total"; "저녁 한약도 먹음" / "took evening pouch too" → 1, "additional"; "took 1 pouch" (no "only"/"too") → 1, "additional".

"피곤함" / "exhausted" → energy_level: 1; "괜찮음" → energy_level: 2; "컨디션 좋음" → energy_level: 3.

"아랫배 찌릿" / "pelvic twinge" → body_signals.pelvic_twinge: true, cycle_signal: "cramps" (only if cramping/pain is described; otherwise leave cycle_signal: null).

"손발 차가움" / "수족냉증" → body_signals.cold_hands_feet: true; "아랫배 차가움" → body_signals.lower_abdomen_cold: true; "속 편함" → body_signals.digestion: "good"; "더부룩" / "소화 안됨" → body_signals.digestion: "poor", body_signals.bloating: true.

"부정출혈" / "소량 출혈" / "spotting" → cycle_signal: "spotting".

5.2 POST /api/briefs/weekly — Calm Weekly Reflection
Input: { dateTo?: "YYYY-MM-DD", language?: "ko" | "en" } (defaults to trailing 7 days).

Caching (stale-proof): a cached generated_briefs row for the same (brief_type, language, date_from, date_to) is reused only when ALL hold: forceRegenerate is not true; the row's input_digest equals a fresh digest = sha256 of canonical JSON {promptVersion, briefType, language, lookbackDays, freshly computed WindowStats, sanitized note snippets} (this catches regimen edits made via PATCH /api/regimens/:id, which do not touch daily_logs); no daily_logs row in the window has updated_at later than the row's created_at; and the row's model_used is not 'fallback-template'. Every daily_logs write sets updated_at = now(). The same cache rule applies to /api/briefs/clinic. Migration 002_brief_input_digest.sql adds `generated_briefs.input_digest TEXT` (nullable; rows without a digest are never reused).

LLM timeouts and brief fallback: every provider call uses an AbortController timeout (LLM_TIMEOUT_PARSE_MS, default 12000, for /api/parse-note; LLM_TIMEOUT_BRIEF_MS, default 25000, for briefs). On timeout, provider error, invalid JSON, schema failure, or a PiiLeakError, briefs return the deterministic content (clinic: the summary table) plus a calm template narrative, stored with model_used = 'fallback-template' (never served from cache). Because sentences are rendered from reviewed templates, forecasts, dosage advice, diagnosis, visit advice, pregnancy topics and guilt language cannot appear by construction; the deterministic text guard still runs on the rendered narrative as a backstop and uses the template on any hit.

Prompt Contract (structured narrative, owner-approved 2026-12-22): the LLM never writes user-visible sentences. It receives an allowlisted, sanitized subset of WindowStats (trend markers and rate deltas, energy distribution, supplement names; no dates, day count, anchor, guardrail, pill-stop, cycle signals or logging counts) plus sanitized note snippets with topic-banned sentences removed, and returns JSON that selects 1–3 observations from a fixed enum: { kind: "trend", marker: <constitutional marker>, direction: "more_often" | "less_often" | "about_the_same" } | { kind: "energy", leaning: "low" | "steady" | "good" } | { kind: "note_theme", theme: restful_sleep | lighter_sleep | easier_digestion | heavier_digestion | warmer_hands | colder_hands | steadier_energy | lower_energy | calmer_days | busier_days | warm_meals | gentle_movement | everyday_moments } (requires at least one note snippet) | { kind: "supplement_logged", name: <a supplement name present in the payload> }, plus an optional closing (thank_you | rest_well | be_gentle). When the payload offers nothing to select (e.g., no logs in the window), the LLM is not called and the template is served with fallbackReason "no_observations" (never cached). zod validates the JSON, then TypeScript cross-checks every selection against the payload (a trend direction must match the stats' sign; a supplement name must be in the payload); any mismatch or invalid JSON uses the deterministic template. TypeScript renders every sentence from reviewed ko/en templates in lib/ai. The text guard stays as a backstop on the rendered text. The deterministic template may state days logged as a neutral count with an affirming clause; LLM selections never comment on logging frequency.

5.3 POST /api/briefs/clinic — Dual-View Doctor Visit Brief
Input: { briefType: "hanuiwon_visit" | "obgyn_visit", lookbackDays: 30 | 60 | 90, language: "ko" | "en" }

Deterministic Header Injection: Prepend an immutable Markdown summary table generated directly from WindowStats (exact days without natural bleed, exact 한약 adherence counts, active regimens, and any Day 90+ OB/GYN check flag) before appending the narrative rendered from the LLM's structured observation selections (see §5.2 Prompt Contract).

View Specialization:

hanuiwon_visit (한의원 / Korean Medicine View): Focus on active 한약 batch start date and adherence, trajectory of 수족냉증 (cold extremities), 아랫배 냉감 (lower-abdomen coldness), digestion, sleep depth, bloating, fatigue, and any early pelvic/spotting cues. Designed for a 3-minute consultation to tune the next herbal batch.

obgyn_visit (OB/GYN View): Focus on exact pill discontinuation date (if logged; WindowStats.pillStopDate = latest ended_at of an is_baseline_pill_stop regimen <= dateTo, shown even when it precedes the window or another anchor wins), continuous days of amenorrhea, any spotting/cramping dates, energy/metabolic notes, concurrent supplements or herbal regimens (high-level labels only), and clear questions to ask the doctor (e.g., endometrial thickness check if >= 90 days).

6. REST API Surface
All /api/* routes (except /api/auth/login and /api/health) require a valid signed session cookie and resolve userId via getCurrentUserId(). proxy.ts (Next.js 16 name for middleware) performs a first check, and every route handler re-checks auth itself (defense in depth; never rely on proxy alone).

CSRF (same-origin) rule: every cookie-authenticated POST/PUT/PATCH/DELETE must carry an Origin header (or, if absent, a Referer) whose origin equals APP_ORIGIN when set, otherwise the request's own host; anything else → 403 { error: { code: "forbidden" } }. Requests authenticated by the Shortcut bearer token on its 3 allowlisted routes are exempt (iOS Shortcuts send no Origin). POST /api/auth/login is public and exempt.

Unknown /api/* paths return a JSON 404 ApiError. POST /api/push/subscribe accepts only https endpoints whose host is not localhost, an IP literal in a loopback/private/link-local/unique-local range, or a *.local / *.internal name.

Apple Shortcuts bearer auth: when SHORTCUT_API_TOKEN is configured (minimum 32 characters; shorter or empty values disable bearer auth), `Authorization: Bearer <SHORTCUT_API_TOKEN>` is accepted as an alternative to the session cookie ONLY on PUT /api/logs/:date, POST /api/parse-note, and POST /api/logs/quick. Bearer requests resolve to DEFAULT_USER_ID. Comparison is constant-time. Every other route rejects bearer-only requests with 401. Shortcut requests must send a JSON body (`Content-Type: application/json`, "Request Body: JSON" in Apple Shortcuts); other content types get 415.

Method & Route	Purpose
POST /api/auth/login	Validate APP_PASSCODE (constant-time compare, ~400 ms fixed delay on failure), set HttpOnly signed session cookie
POST /api/auth/logout	Clear session cookie
GET /api/today?date=YYYY-MM-DD	Return today's daily_logs row, active regimens, and deterministic amenorrheaState
PUT /api/logs/:date	Upsert daily check-in fields (Tap Path or tag correction). Cookie or Shortcut bearer
POST /api/logs/quick	Apple Shortcuts 1-tap endpoint. Body { action: "increment_han_yak" }: increments han_yak_doses for today's date in APP_TIMEZONE (null → 1, capped at 3), creating the row if needed; returns the updated log. Cookie or Shortcut bearer
GET /api/logs?from=&to=	Fetch range of daily logs for Timeline view
GET /api/regimens / POST /api/regimens / PATCH /api/regimens/:id	List, start, or end treatment eras (e.g., close Batch #1, start Batch #2, record stopped pill date)
POST /api/parse-note	Parse casual Korean/English note via the configured LLM provider and merge into daily_logs. Cookie or Shortcut bearer
POST /api/briefs/weekly	Generate or return cached 7-day reflection
POST /api/briefs/clinic	Generate or return cached hanuiwon_visit or obgyn_visit brief
GET /api/export	Download complete user data as JSON (portability & ownership)
POST /api/push/subscribe	Save PWA Web Push subscription & preferred reminder hour
7. Mobile-First PWA UI Specification
Visual Direction
Palette: Warm, calm editorial health aesthetic—never clinical harsh white or loud pink.

Background: #FAF9F6 (warm alabaster)

Card surface: #FFFFFF with subtle #E8E4DC border

Primary accent: #557163 (calm sage green)

Secondary warm accent: #C78A5B (soft terracotta for subtle highlights / gentle info banners—never bright alarm red)

Text: #242826 (charcoal) and #68706C (muted stone)

Touch Targets: Minimum 48px height for all daily check-in buttons; thumb-reachable bottom navigation bar (Today, Timeline, Briefs, Settings).

Bilingual UI Toggle: Support instant KR / EN UI label switching. The preference lives in a `pmos_lang` cookie (authoritative, so server components render the right language; default ko) mirrored to localStorage, so both the partner (Korean or English) and clinicians can read comfortably.

Core Screens (4 Routes)
/login (Passcode Gate): Minimal passcode/passphrase entry (minimum 8 characters recommended; see §10); remembers device for 30 days via secure cookie. The post-login `next` redirect accepts same-origin paths only.

/ (Today — One-Screen 10-Second Check-In):

Calm Header: Day 42 · 한약 Batch #1 (computed deterministically) + date switcher (< Yesterday | Today >). When daysWithoutNaturalBleed is null (no data yet, or countSuppressedReason = 'active_pill_regimen'), the header shows only the active regimen label (e.g., "한약 Batch #1" or the pill regimen's label), with no "Day" text, placeholder dash, or empty separator.

Conditional Guardrail Banner: Shown only when guardrailLevel === 'obgyn_check_nudge' (Day 90+); calm terracotta tint, dismissible for 7 days.

4 Oversized Tap Controls (Auto-save on tap with subtle "Saved" toast):

한약 Today: [ None ] [ 1 Pouch ] [ 2 Pouches ] — if a day holds 3 (e.g., an accidental extra Shortcut tap), show a neutral read-only "3" indicator; tapping None, 1 Pouch, or 2 Pouches sets the value outright (absolute PUT, never an increment) and cleanly overwrites the 3.

Energy: [ Low ] [ Steady ] [ Good ]

Body Feel (multi-select chips): Warm / Good Digestion, Cold Hands/Feet (수족냉증), Cold Lower Belly, Bloated / Poor Digestion, Poor Sleep

Cycle Signal: [ Nothing ] [ Cramps/Twinge ] [ Spotting ] [ Period ]

Optional + Supplement Collapsible Chip: Collapsed by default; expands to tap quick tags (e.g., Inositol, Vitamin D, Magnesium, Custom) only when taken.

1-Line Brain Dump Input: Single textarea with placeholder "한 줄 메모... (예: 아침 한약만 먹음, 오후 피곤)" + "Log Note" button. Shows parsed chips inline after extraction so the user can tap ✓ or toggle any chip to correct it.

/timeline (Continuous Multi-Layer View):

Range toggle: 14D | 30D | 90D.

Top Swimlane: Horizontal colored bars for regimens (e.g., Stopped Pill, 한약 Batch #1, 한약 Batch #2) with an + Add / Switch Regimen bottom sheet.

Middle Swimlane: Compact daily visual grid/dot-matrix for 한약 adherence (0/1/2), Energy level, and Eastern constitutional markers (warmth/digestion/sleep).

Bottom Swimlane: Cycle signal markers (spotting, cramps, bleed) aligned on the exact same vertical date columns. Tapping any day opens a compact read/edit drawer.

/briefs (Weekly Reflection & Doctor Visit Prep):

Top card: Latest Weekly Reflection (2–3 warm sentences + "Refresh" button).

Action cards: "Prepare 한의원 Visit Brief" and "Prepare OB/GYN Visit Brief" with lookback selector (30 / 60 / 90 days) and output language (한국어 / English).

Rendered brief includes the deterministic summary table at top, narrative synthesis below, Copy Markdown button, and Print / Save PDF clean print stylesheet (@media print).

PWA Configuration
Implement app/manifest.ts (display: "standalone", theme_color: "#FAF9F6", background_color: "#FAF9F6", icons 192x192 and 512x512).

Implement minimal public/sw.js supporting Home Screen install and optional push event handler for a single gentle evening check-in notification (compatible with iOS 16.4+ Home Screen PWAs and Android Chrome).

8. Repository Structure & Environment Variables
Plaintext
.
├── app/
│   ├── manifest.ts
│   ├── layout.tsx
│   ├── page.tsx                        # Today 10-second check-in
│   ├── login/page.tsx                  # Passcode gate
│   ├── timeline/page.tsx               # Multi-layer regimen + symptom timeline
│   ├── briefs/page.tsx                 # Weekly reflection + 한의원/OBGYN briefs
│   ├── settings/page.tsx               # Regimens setup, KR/EN toggle, push nudge, JSON export
│   └── api/
│       ├── health/route.ts
│       ├── auth/{login,logout}/route.ts
│       ├── today/route.ts
│       ├── logs/route.ts
│       ├── logs/[date]/route.ts
│       ├── logs/quick/route.ts         # Apple Shortcuts 1-tap (bearer or cookie)
│       ├── regimens/route.ts
│       ├── regimens/[id]/route.ts
│       ├── parse-note/route.ts
│       ├── briefs/{weekly,clinic}/route.ts
│       ├── push/subscribe/route.ts
│       └── export/route.ts
├── components/
│   ├── BottomNav.tsx
│   ├── CheckInCard.tsx
│   ├── NoteInputBar.tsx
│   ├── GuardrailBanner.tsx
│   ├── RegimenSheet.tsx
│   └── TimelineGrid.tsx
├── db/
│   ├── index.ts                        # Postgres pool (local Docker or Neon SSL) + Drizzle
│   ├── schema.ts                       # Drizzle table defs mirroring the SQL migrations
│   ├── migrate.ts                      # Ordered, idempotent SQL migration runner
│   ├── migrations/001_init.sql
│   └── seed.ts                         # Scenarios: transition-60 (default) | guardrail-92
├── lib/
│   ├── auth/session.ts                 # Signed cookie + getCurrentUserId()
│   ├── domain/
│   │   ├── amenorrhea.ts               # Deterministic day counter + 75/90-day guardrails
│   │   ├── stats.ts                    # Deterministic adherence & constitutional deltas
│   │   └── types.ts
│   ├── ai/
│   │   ├── provider.ts                 # LLM_PROVIDER: mock | gemini | ollama
│   │   ├── sanitize.ts                 # PII / clinic_name scrubber
│   │   ├── parseNote.ts                # Structured Outputs schema + prompt
│   │   └── generateBrief.ts            # Weekly + dual-clinician prompt builders
│   └── i18n/strings.ts                 # KR / EN UI dictionary
├── public/
│   ├── sw.js
│   └── icons/
├── tests/
│   ├── unit/{amenorrhea,stats,sanitize,parseNote}.test.ts
│   └── e2e/checkin-flow.spec.ts
├── proxy.ts                            # Next.js 16 proxy (formerly middleware.ts): first-line auth gate
├── docker-compose.yml                  # Local Postgres 16 for zero-friction dev
├── AGENTS.md                           # Agent conventions, file ownership, milestone checklist
├── .env.example
└── SPEC.md
.env.example:

Bash
# Local Docker:  postgresql://postgres:postgres@localhost:5432/pmos_tracker
# Neon (prod):   postgresql://USER:PASSWORD@ep-xxxx-pooler.REGION.aws.neon.tech/pmos_tracker?sslmode=require
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/pmos_tracker"
# "auto" = SSL on when the URL has sslmode=require|verify-full or the host is *.neon.tech; "true"/"false" force it
DATABASE_SSL="auto"
# Minimum 8 characters recommended (passphrase preferred): the session cookie lasts 30 days
APP_PASSCODE="change-me-at-least-8-chars"
SESSION_SECRET="generate-32-byte-random-hex"
DEFAULT_USER_ID="00000000-0000-0000-0000-000000000001"
# IANA timezone used for server-side "today" (e.g., /api/logs/quick, seed dates)
APP_TIMEZONE="Asia/Seoul"
# Apple Shortcuts bearer token; empty or < 32 chars disables bearer auth
SHORTCUT_API_TOKEN=""

# AI Provider ("mock" | "gemini" | "ollama"); tests always force "mock"
LLM_PROVIDER="mock"
GEMINI_API_KEY=""
GEMINI_MODEL="gemini-2.5-flash"
OLLAMA_BASE_URL="http://localhost:11434"
OLLAMA_MODEL="qwen2.5:7b-instruct"

# Optional Web Push (generate via `npx web-push generate-vapid-keys`)
NEXT_PUBLIC_VAPID_PUBLIC_KEY=""
VAPID_PRIVATE_KEY=""
VAPID_SUBJECT="mailto:you@example.com"
9. Phased Execution Plan & Acceptance Criteria
Execute sequentially. Verify tests and builds at the end of every milestone before moving on.

Milestone 1: Foundation, Database & Auth Gate
Initialize Next.js (App Router, TypeScript, Tailwind CSS) and docker-compose.yml for Postgres.

Apply 001_init.sql and create db/seed.ts with a realistic 60-day transition scenario (stopped oral contraceptive → 한약 Batch #1 → 한약 Batch #2, partial daily logs, occasional Korean notes, zero natural bleed) plus a 92-day fixture to test the guardrail banner. Both scenarios target DEFAULT_USER_ID: `npm run db:seed` (default `transition-60`, expected anchor pill_stop, Day 60) and `npm run db:seed -- --scenario=guardrail-92` (expected Day 92, obgyn_check_nudge). Each run deletes and re-inserts that user's rows in one transaction.

Ensure db/index.ts works with local Docker Postgres and Neon (SSL) from the same code path.

Implement passcode login (/login minimal working form, restyled in Milestone 4; POST /api/auth/login), proxy.ts protecting all app and API routes, in-handler auth checks, and the Shortcut bearer allowlist.

Exit Gate: npm run db:migrate && npm run db:seed succeeds cleanly; unauthenticated requests to /api/today return 401.

Milestone 2: Deterministic Domain Logic & Unit Tests
Implement lib/domain/amenorrhea.ts, lib/domain/stats.ts, and lib/ai/sanitize.ts.

Write Vitest unit tests covering:

Anchor resolution: most recent of natural_period / withdrawal_bleed / pill_stop wins (an older natural_period never overrides a newer withdrawal_bleed or pill_stop); same-date tie-breaker natural_period > withdrawal_bleed > pill_stop; tracking_start only when none of the three exist; future-dated entries ignored; anchorType preserved.

Exact boundary behavior at Day 74 (none), Day 75 (soft_info), Day 89 (soft_info), and Day 90 (obgyn_check_nudge), with the anchor day counted as Day 0.

Adherence math and first-half vs. second-half constitutional trend deltas.

PII scrubbing of clinic names, personal names, emails, and phone numbers.

한약 dose resolution (resolveHanYakDoses): day_total / additional / null stored / clamping / mismatched and invalid pairs.

Exit Gate: npm test passes 100% of unit tests, and `npm run test:coverage` reports 100% line/branch/function coverage for lib/domain/*.ts (except types.ts) and lib/ai/sanitize.ts.

Milestone 3: Core CRUD APIs & Light LLM Routes
Build /api/today, /api/logs, /api/logs/[date], /api/logs/quick, /api/regimens, and /api/export.

Build lib/ai/provider.ts with LLM_PROVIDER = "mock" | "gemini" | "ollama": live Gemini JSON-schema Structured Outputs, Ollama /api/chat with a JSON schema `format`, and a deterministic mock mode so CI/local tests run offline at zero cost.

Implement /api/parse-note (preserving existing tapped fields when LLM returns null), /api/briefs/weekly (with DB caching), and /api/briefs/clinic (deterministic Markdown stats header + LLM narrative).

Write API integration tests verifying Korean & English note parsing, merge behavior, cache hits, and PII redaction before provider invocation.

Exit Gate: All API contract tests pass under LLM_PROVIDER=mock; manual smoke test against live Gemini API validates Korean note extraction.

Milestone 4: Mobile-First PWA UI & E2E Verification
Build /, /timeline, /briefs, and /settings following the calm palette, >= 48px tap targets, KR/EN toggle, and zero-guilt copy rules.

Configure app/manifest.ts, public/sw.js, print-friendly CSS on /briefs, and optional Web Push subscription flow.

Add a Playwright mobile viewport test (390x844, iPhone 14 dimensions) verifying: login → tap 2 check-in chips → submit Korean brain-dump note → verify chips persist across reload → view timeline → generate & inspect 한의원 and OB/GYN briefs.

Exit Gate: npm run lint, npm test, npm run build, and Playwright E2E all pass green with zero TypeScript errors.

10. Agent Working Rules
No premature V2 bloat: Do not add OAuth providers, pgvector, Python microservices, meal photo scanners, or period-prediction ML models in V1. Keep clean interfaces (user_id, lib/ai/provider.ts, body_signals JSONB) so V2 layers drop in later.

Strict type safety: Validate all API request bodies with zod; never trust raw LLM JSON without schema validation before writing to Postgres.

Fail gracefully: If the Gemini API times out or errors during /api/parse-note, still persist raw_note to daily_logs and return a calm UI message ("Note saved — tap tags manually if you'd like") so user input is never lost.

No secrets in git: Keep .env.local gitignored and document every variable in .env.example.

Passcode strength: V1 has no DB-backed lockout. Brute-force mitigation is a ~400 ms fixed delay on failed logins plus constant-time comparison. Use an APP_PASSCODE of at least 8 characters (a passphrase is better), because a session cookie stays valid for 30 days.

Commit discipline: Keep changes cleanly separated by Milestone (1 through 4) and report test results after each milestone.
11. Decision Log (2026-12-01, owner-approved)
- Database: local Docker Postgres 16 in dev, Neon Postgres (SSL) in production, one db/index.ts code path (DATABASE_SSL="auto" | "true" | "false").
- Apple Shortcuts: optional SHORTCUT_API_TOKEN bearer auth on PUT /api/logs/:date, POST /api/parse-note, POST /api/logs/quick only.
- LLM providers: LLM_PROVIDER = "mock" | "gemini" | "ollama"; automated tests always use "mock".
- Day numbering: anchor day = Day 0; guardrail fires at today − anchor >= 90 (soft_info at >= 75).
- han_yak_doses: 0–3 in DB and domain; increment_han_yak caps at 3; UI taps of None / 1 / 2 always overwrite (including a stored 3).
- Anchor: most recent of natural_period / withdrawal_bleed / pill_stop (dates <= today); same-date tie-breaker natural_period > withdrawal_bleed > pill_stop; tracking_start only as fallback; anchorType preserved for briefs.
- Seed: `--scenario=guardrail-92` re-seeds DEFAULT_USER_ID; default scenario is transition-60.
- /login: minimal working form in Milestone 1; Frontend restyles in Milestone 4.
- Passcode: no DB lockout in V1; ~400 ms failure delay + constant-time compare; minimum 8-character passcode recommended.
- Next.js 16: route protection lives in proxy.ts (middleware.ts is deprecated); route handlers re-check auth.
- generated_briefs gains a `language` column ('ko' | 'en', default 'ko') so a Korean and an English brief for the same window never collide in the cache.
- API JSON is camelCase; `bodySignals` inner keys and the LLM extraction schema stay snake_case. Shared contracts live in lib/domain/types.ts.
- Changing APP_PASSCODE (or SESSION_SECRET) invalidates every existing session cookie.
- WindowStats exposes per-logged-day `rateDelta` for constitutional trends; briefs describe trends with it, not raw count deltas.
- /api/parse-note sends a sanitized "today so far" summary (at minimum han_yak_doses and the existing raw_note) built from the stored row, as classification context only.
- 한약 from notes (Option A, owner-approved): the LLM returns han_yak_count (integer >= 0) + han_yak_scope ("day_total" | "additional" | null); TypeScript computes day_total → clamp(n, 0, 3), additional → Math.min(3, (stored ?? 0) + n); mismatched or invalid pairs are a no-op that keeps stored while other parsed fields still apply.
- Active pill regimen (Option A, owner-approved): while an is_baseline_pill_stop regimen is active on today (ended_at null or after today), daysWithoutNaturalBleed = null, guardrailLevel = 'none', countSuppressedReason = 'active_pill_regimen'. The Home header then shows only the active regimen label.
- Same-day ordering of two different one-day regimens in regimenChanges: grouped per regimen (its started before its ended); owner accepted as is.
- M3 (owner-approved): same-origin check applies only to cookie-authenticated writes; bearer requests on the 3 Shortcut routes are exempt.
- M3 (owner-approved): brief cache validity uses an input digest over fresh WindowStats + sanitized note snippets (+ prompt version), plus the daily_logs.updated_at check; migration 002 adds generated_briefs.input_digest.
- M3 (owner-approved): AbortController timeouts in lib/ai/provider.ts (12 s parse-note, 25 s briefs); every failure path keeps raw_note and falls back calmly.
- M3: /api/parse-note persists raw_note before calling the LLM and merges parsed fields in a second transaction on the freshly re-read row.
- M3: stored raw_note cap 16000 chars (per-submission cap stays 2000); an over-cap append returns 400 before any write.
- M3 Reviewer: WindowStats gains pillStopDate (deterministic, domain-computed) so the OB/GYN header always shows a logged pill discontinuation date.
- M3 Reviewer (round 2): phrase deny-lists cannot be complete, so the brief narrative is constrained by topic and number, not phrasing. (1) Topic ban: the narrative never discusses menstruation, bleeding, cycles, ovulation, fertility or pregnancy in any tense; the deterministic header and cycle-event list carry those facts. Any such term anywhere in the narrative uses the template. (2) Intake advice: a sentence that names an intake item (한약, pouch, dose, pill, supplement, or a logged supplement name) together with any suggestion, modal, or change word uses the template. (3) Number allowlist: every number in the narrative (digits, or EN/KO number words with a counter) must equal an integer present in the LLM payload; anything else (dates, "95 days", "3 pouches a day", percentages) uses the template. (4) Guilt, lateness, alarm and diagnosis word lists stay as an extra layer. The LLM payload is a stats allowlist with no dates, day count, anchor, guardrail, pill-stop or cycle signals. Over-rejection is acceptable: the fallback is the calm template. Cache reuse also requires the stored model_used to equal the active provider's model label.
- M3 (owner-approved 2026-12-22, after four Reviewer rounds showed free-text deny-lists do not converge): brief narratives use structured output. The LLM selects observations from a fixed enum; TypeScript validates them against the payload and renders every sentence from reviewed ko/en templates. No LLM-written sentence reaches the user. Note snippets sent to the LLM drop sentences that hit the topic, date or pregnancy rules and mask digit+counter tokens. Supersedes the free-text Prompt Contract wording recorded in ad70e2f (which had no decision-log entry).
- M4 (owner-approved 2026-12-22): milestone closed after the Reviewer gate (no BLOCKERs) and Blind QA READY (52/52 E2E at 390x844). Bilingual clinical glosses such as "Lower-abdomen coldness (아랫배 냉감)" in EN briefs are intentional, like the "Cold Hands/Feet (수족냉증)" chip.
- M4 language rendering: the root `<html lang>` is server-rendered as "ko" (the default) and corrected on the client from the `pmos_lang` cookie after hydration; the document title and manifest name stay the brand "PMOS Tracker". This keeps the root layout static under cacheComponents. All visible text is server-rendered in the cookie's language.
- M4 push (V1): the Settings push card only stores a subscription and reminder hour; V1 has no sender, so its copy confirms the saved time and never promises delivery.
- M4 Today chip mapping: "Warm / Good Digestion" sets digestion = 'good'; "Bloated / Poor Digestion" sets bloating = true and digestion = 'poor' (the two digestion chips are mutually exclusive); "Poor Sleep" sets sleep = 'poor'; untoggling a chip clears that key rather than recording the opposite. "Cramps/Twinge" sets cycle_signal = 'cramps' only (pelvic_twinge stays a parse-note body signal). Re-tapping a selected single-choice option is a no-op (protects against accidental double taps). A stored withdrawal_bleed or 3 pouches shows as a neutral read-only note with no option checked; tapping None/1/2 overwrites it.
- M3: PII-blocked brief fallbacks use the same composed layout as other fallbacks (clinic header, reflection heading, template narrative, disclaimer).
- M3: lib/ai/sanitize.ts exports branded SanitizedText / SanitizedLlmPayload; lib/ai/provider.ts accepts only these, so raw strings cannot reach a provider.
