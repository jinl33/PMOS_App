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
Database	PostgreSQL (Supabase free tier or local Docker Postgres) + Drizzle ORM (or SQL migrations)	Every table includes user_id UUID NOT NULL so enabling Supabase Auth + RLS requires zero schema rewrite
Authentication	Single-user PIN/passcode gate (APP_PASSCODE) issuing an HttpOnly, Secure, SameSite=Lax signed session cookie	Swap middleware to Supabase Auth / OAuth while keeping getCurrentUserId() contract identical
AI / LLM Layer	Lightweight Gemini API client (@google/genai, e.g., gemini-2.5-flash) with Structured Outputs (application/json) abstracted behind lib/ai/provider.ts	Add FastAPI microservice for YOLOv8 LH-strip quantification, bilingual 한약 pouch/lab OCR, and pgvector guideline RAG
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
    han_yak_doses       SMALLINT CHECK (han_yak_doses BETWEEN 0 AND 3), -- 0=none, 1=morning/evening, 2=both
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

Anchor date resolution (in priority order):

Most recent daily_logs.log_date where cycle_signal = 'natural_period'.

Most recent daily_logs.log_date where cycle_signal = 'withdrawal_bleed'.

Most recent regimens.ended_at where is_baseline_pill_stop = TRUE.

Earliest recorded regimens.started_at or daily_logs.log_date.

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

Behavior: Calls Gemini Structured Outputs (responseMimeType: "application/json", temperature: 0.1) using the strict schema below. Merges non-null extracted fields onto the day's daily_logs row without wiping manually tapped fields unless explicitly overridden, saves raw extraction to llm_parsed_json, sets user_verified = false, and returns the merged log so the UI can show lightweight confirmation chips.

Strict JSON Schema for Structured Outputs:

JSON
{
  "type": "object",
  "properties": {
    "han_yak_doses": { "type": "integer", "nullable": true, "minimum": 0, "maximum": 3 },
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

Mapping hints:

"아침 한약만 먹음" / "took 1 pouch" → han_yak_doses: 1; "한약 두 번 다 먹음" → han_yak_doses: 2; "오늘 한약 못 먹음" → han_yak_doses: 0.

"피곤함" / "exhausted" → energy_level: 1; "괜찮음" → energy_level: 2; "컨디션 좋음" → energy_level: 3.

"아랫배 찌릿" / "pelvic twinge" → body_signals.pelvic_twinge: true, cycle_signal: "cramps" (only if cramping/pain is described; otherwise leave cycle_signal: null).

"손발 차가움" / "수족냉증" → body_signals.cold_hands_feet: true; "아랫배 차가움" → body_signals.lower_abdomen_cold: true; "속 편함" → body_signals.digestion: "good"; "더부룩" / "소화 안됨" → body_signals.digestion: "poor", body_signals.bloating: true.

"부정출혈" / "소량 출혈" / "spotting" → cycle_signal: "spotting".

5.2 POST /api/briefs/weekly — Calm Weekly Reflection
Input: { dateTo?: "YYYY-MM-DD", language?: "ko" | "en" } (defaults to trailing 7 days).

Caching: Return existing row from generated_briefs if one was already generated for the same (brief_type, date_from, date_to) and no new logs were updated since created_at (unless forceRegenerate: true).

Prompt Contract: Feed WindowStats + sanitized raw_note snippets. Instruct the LLM to write 2–3 calm, supportive sentences noting subtle shifts (e.g., energy, warmth, digestion, or consistency). Strictly forbid guilt language, period date predictions, or medical advice.

5.3 POST /api/briefs/clinic — Dual-View Doctor Visit Brief
Input: { briefType: "hanuiwon_visit" | "obgyn_visit", lookbackDays: 30 | 60 | 90, language: "ko" | "en" }

Deterministic Header Injection: Prepend an immutable Markdown summary table generated directly from WindowStats (exact days without natural bleed, exact 한약 adherence counts, active regimens, and any Day 90+ OB/GYN check flag) before appending the LLM narrative synthesis.

View Specialization:

hanuiwon_visit (한의원 / Korean Medicine View): Focus on active 한약 batch start date and adherence, trajectory of 수족냉증 (cold extremities), 아랫배 냉감 (lower-abdomen coldness), digestion, sleep depth, bloating, fatigue, and any early pelvic/spotting cues. Designed for a 3-minute consultation to tune the next herbal batch.

obgyn_visit (OB/GYN View): Focus on exact pill discontinuation date (if logged), continuous days of amenorrhea, any spotting/cramping dates, energy/metabolic notes, concurrent supplements or herbal regimens (high-level labels only), and clear questions to ask the doctor (e.g., endometrial thickness check if >= 90 days).

6. REST API Surface
All /api/* routes (except /api/auth/login and /api/health) require a valid signed session cookie and resolve userId via getCurrentUserId().

Method & Route	Purpose
POST /api/auth/login	Validate APP_PASSCODE, set HttpOnly signed session cookie
POST /api/auth/logout	Clear session cookie
GET /api/today?date=YYYY-MM-DD	Return today's daily_logs row, active regimens, and deterministic amenorrheaState
PUT /api/logs/:date	Upsert daily check-in fields (Tap Path or tag correction)
GET /api/logs?from=&to=	Fetch range of daily logs for Timeline view
GET /api/regimens / POST /api/regimens / PATCH /api/regimens/:id	List, start, or end treatment eras (e.g., close Batch #1, start Batch #2, record stopped pill date)
POST /api/parse-note	Parse casual Korean/English note via LLM Structured Outputs and merge into daily_logs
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

Bilingual UI Toggle: Support instant KR / EN UI label switching stored in localStorage so both the partner (Korean or English) and clinicians can read comfortably.

Core Screens (4 Routes)
/login (Passcode Gate): Minimal 4-to-6-digit passcode entry; remembers device for 30 days via secure cookie.

/ (Today — One-Screen 10-Second Check-In):

Calm Header: Day 42 · 한약 Batch #1 (computed deterministically) + date switcher (< Yesterday | Today >).

Conditional Guardrail Banner: Shown only when guardrailLevel === 'obgyn_check_nudge' (Day 90+); calm terracotta tint, dismissible for 7 days.

4 Oversized Tap Controls (Auto-save on tap with subtle "Saved" toast):

한약 Today: [ None ] [ 1 Pouch ] [ 2 Pouches ]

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
│   ├── index.ts                        # Postgres pool + Drizzle/query helpers
│   ├── schema.ts
│   ├── migrations/001_init.sql
│   └── seed.ts                         # Realistic 90-day post-pill + 한약 synthetic seed
├── lib/
│   ├── auth/session.ts                 # Signed cookie + getCurrentUserId()
│   ├── domain/
│   │   ├── amenorrhea.ts               # Deterministic day counter + 75/90-day guardrails
│   │   ├── stats.ts                    # Deterministic adherence & constitutional deltas
│   │   └── types.ts
│   ├── ai/
│   │   ├── provider.ts                 # Gemini SDK wrapper + mock provider for tests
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
├── docker-compose.yml                  # Local Postgres 16 for zero-friction dev
├── .env.example
└── SPEC.md
.env.example:

Bash
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/pmos_tracker"
APP_PASSCODE="change-me-6-digits"
SESSION_SECRET="generate-32-byte-random-hex"
DEFAULT_USER_ID="00000000-0000-0000-0000-000000000001"

# AI Provider ("gemini" | "mock")
LLM_PROVIDER="gemini"
GEMINI_API_KEY=""
GEMINI_MODEL="gemini-2.5-flash"

# Optional Web Push (generate via `npx web-push generate-vapid-keys`)
NEXT_PUBLIC_VAPID_PUBLIC_KEY=""
VAPID_PRIVATE_KEY=""
VAPID_SUBJECT="mailto:you@example.com"
9. Phased Execution Plan & Acceptance Criteria
Execute sequentially. Verify tests and builds at the end of every milestone before moving on.

Milestone 1: Foundation, Database & Auth Gate
Initialize Next.js (App Router, TypeScript, Tailwind CSS) and docker-compose.yml for Postgres.

Apply 001_init.sql and create db/seed.ts with a realistic 60-day transition scenario (stopped oral contraceptive → 한약 Batch #1 → 한약 Batch #2, partial daily logs, occasional Korean notes, zero natural bleed) plus a 92-day fixture to test the guardrail banner.

Implement passcode login (/login, POST /api/auth/login) and middleware.ts protecting all app and API routes.

Exit Gate: npm run db:migrate && npm run db:seed succeeds cleanly; unauthenticated requests to /api/today return 401.

Milestone 2: Deterministic Domain Logic & Unit Tests
Implement lib/domain/amenorrhea.ts, lib/domain/stats.ts, and lib/ai/sanitize.ts.

Write Vitest unit tests covering:

Anchor date precedence (natural_period > withdrawal_bleed > pill_stop > tracking_start).

Exact boundary behavior at Day 74 (none), Day 75 (soft_info), Day 89 (soft_info), and Day 90 (obgyn_check_nudge).

Adherence math and first-half vs. second-half constitutional trend deltas.

PII scrubbing of clinic names, personal names, emails, and phone numbers.

Exit Gate: npm test passes 100% of unit tests.

Milestone 3: Core CRUD APIs & Light LLM Routes
Build /api/today, /api/logs, /api/logs/[date], /api/regimens, and /api/export.

Build lib/ai/provider.ts with both live Gemini Structured Outputs support and a deterministic LLM_PROVIDER=mock mode so CI/local tests run offline at zero cost.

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

Commit discipline: Keep changes cleanly separated by Milestone (1 through 4) and report test results after each milestone.