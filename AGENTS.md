<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# AGENTS.md — PMOS/PCOS Tracker

Source of truth: `SPEC.md`. If this file and SPEC.md disagree, SPEC.md wins — report the conflict to the Orchestrator so both are fixed.

## Commands
- `docker compose up -d db` — local Postgres 16 on :5432
- `npm run db:migrate` — apply `db/migrations/*.sql` in order; idempotent (tracked in `schema_migrations`)
- `npm run db:seed` — reset DEFAULT_USER_ID data to the `transition-60` scenario (anchor pill_stop, Day 60)
- `npm run db:seed -- --scenario=guardrail-92` — reset DEFAULT_USER_ID to the Day-92 fixture (obgyn_check_nudge)
- `npm run dev` | `npm run build` | `npm run lint` | `npm run typecheck`
- `npm test` — Vitest (projects `unit` + `integration`); always `LLM_PROVIDER=mock`; no network. Integration needs `docker compose up -d db`.
- `npm run test:unit` — unit project only (no DB)
- `npm run test:integration` — route tests against the dedicated `pmos_tracker_test` DB (auto-created + migrated by `tests/integration/globalSetup.ts`; refuses non-local hosts and names not ending in `_test`). Files run sequentially.
- `npm run test:e2e` — Playwright, 390x844 viewport. Boots its own `next build` + `next start -p 3001` against the dedicated `pmos_tracker_e2e_test` DB (created, migrated and seeded by the Playwright global setup). Never uses port 3000.

Scripts that run outside Next (`db:*`) load `.env.local` via `tsx --env-file-if-exists=.env.local`.

## Locked stack
- Next.js 16 App Router, React 19, TypeScript strict, Tailwind v4 (tokens in `app/globals.css` `@theme`). `cacheComponents` is on.
- Postgres 16 — Docker locally, Neon in production — via one `pg` Pool + Drizzle query builder (`db/index.ts`). Schema changes only through hand-written SQL in `db/migrations/`; `db/schema.ts` mirrors the SQL.
- zod v4 at every boundary. Vitest (unit/API) + Playwright (E2E).
- All LLM calls go through `lib/ai/provider.ts` (`mock | gemini | ollama`).
- Route protection: `proxy.ts` (Next 16 name for middleware, Node runtime) PLUS an auth check inside every route handler.

## File ownership (write scope)
| Owner        | Paths |
|--------------|-------|
| Orchestrator | root config (package.json, package-lock.json, tsconfig.json, next.config.ts, eslint.config.mjs, vitest.config.ts, docker-compose.yml, .env.example, .gitignore), `scripts/`, AGENTS.md, SPEC.md, `lib/domain/types.ts`, git commits |
| Backend      | `db/`, `lib/domain/*` except types.ts, `lib/ai/`, `lib/auth/`, `lib/server/` (env, clock, repo), `app/api/` (shared route helpers in `app/api/_lib/`), `proxy.ts`, `tests/unit/`, `tests/api/`, `tests/integration/` except `globalSetup.ts` and `db-harness.test.ts` (Orchestrator-owned harness) |
| Frontend     | `app/**` except `app/api/`, `components/`, `lib/i18n/`, `public/`, `tests/unit/ui-*.test.ts` (unit tests for pure UI helpers) |
| QA           | `tests/e2e/`, `playwright.config.ts` |
| Reviewer     | read-only, everywhere |

- Only the Orchestrator edits `lib/domain/types.ts`. Need a contract change? Stop, report `BLOCKED`, include the proposed diff.
- Never edit a file outside your scope, even for a typo. Report it instead.
- Need a new dependency or npm script? Report it; the Orchestrator installs it.
- Do not run `git commit`, `git reset`, `git checkout`, or `git stash`. The Orchestrator owns git.

## Domain rules
- Calendar dates are `IsoDate` strings (`YYYY-MM-DD`) end to end. Server-side "today" is computed in `APP_TIMEZONE`.
- `lib/domain/*` are pure functions: no DB, no fetch, no `new Date()` / `Date.now()`. Pass `today` in.
- Anchor = most recent of natural_period / withdrawal_bleed / pill_stop with date <= today. Same-date tie-breaker: natural_period > withdrawal_bleed > pill_stop. Fallback `tracking_start` = earliest regimen start or log date, only when none of the three exist. Always return `anchorType` and `anchorDate`.
- `daysWithoutNaturalBleed = today − anchorDate` in whole calendar days (anchor day = Day 0). Guardrail: < 75 `none`, 75–89 `soft_info`, >= 90 `obgyn_check_nudge`. Header, banner, and briefs show this same number.
- Ignore log and regimen dates later than `today` in all domain math.
- `han_yak_doses` is 0–3. `increment_han_yak` caps at 3. UI taps of None/1/2 are absolute writes that overwrite any stored value, including 3.

## API rules
- Every route handler: auth first (`requireUser`), then zod-parse params/query/body, then query scoped by that `userId`. Never take `user_id` from client input.
- Bearer `SHORTCUT_API_TOKEN` works ONLY on `PUT /api/logs/:date`, `POST /api/parse-note`, `POST /api/logs/quick`, and only when the token is set and ≥ 32 chars. Bearer resolves to DEFAULT_USER_ID.
- Error shape: `{ "error": { "code": string, "message": string } }` with the matching HTTP status (400 validation, 401 auth, 404 missing, 500 unexpected). Never leak stack traces or SQL.
- With `cacheComponents` on, a GET handler that reads no request data may be prerendered at build time. Every GET handler must read the request (auth does this) or call `await connection()` before touching the DB.
- Any `try/catch` in a route handler must call `unstable_rethrow(err)` (from `next/navigation`) first, so Next's internal control-flow errors are not swallowed. `withApiErrors` in `app/api/_lib/http.ts` already does this.
- DB → DTO mapping: DATE columns are `YYYY-MM-DD` strings; TIMESTAMPTZ columns come back as JS `Date` → serialize with `toISOString()`. `regimens.focus_tags` and `regimens.is_baseline_pill_stop` are nullable in SQL → coalesce to `[]` / `false`.
- `db:seed` refuses non-localhost hosts unless `--allow-remote` is passed. Never pass it against production.
- Every `daily_logs` write sets `updated_at = now()` explicitly (brief cache depends on it; there is no trigger).
- Cookie-authenticated mutations (POST/PUT/PATCH/DELETE) must also pass a same-origin check (`Origin`, or `Referer` only when Origin is absent; compared to APP_ORIGIN or the request host; else 403 `forbidden`) as CSRF defense beyond SameSite=Lax. Bearer requests on the 3 allowlisted routes are exempt. Set APP_ORIGIN behind any proxy that rewrites Host.
- Unknown `/api/*` paths return ApiError JSON 404 (catch-all route, M3).
- Apple Shortcuts must send "Request Body: JSON" (`Content-Type: application/json`); form bodies get 415. Setup notes: `docs/apple-shortcuts.md`.
- Brief cache comparison (M3): compare canonical JSON (sorted keys, after a JSON round-trip) of fresh vs stored WindowStats; the rounding helper normalizes `-0` to `0`.

## LLM rules
- Build payloads only from `lib/ai/sanitize.ts` output: no UUIDs, user_id, clinic_name, names, phones, emails, or addresses.
- zod-validate every LLM response before any DB write.
- The LLM never counts days, computes averages or adherence, picks dates, or sets guardrail levels. Those come from `lib/domain/`.
- On any LLM error or timeout in `/api/parse-note`, still persist `raw_note` and return the calm fallback ("Note saved — tap tags manually if you'd like").
- No diagnosis, no ovulation/bleed date prediction, no dosage advice in prompts or outputs.
- Every `lib/ai/sanitize.ts` call takes a ScrubContext from `buildScrubContext(allUserRegimens)`; never pass `{}` in production code.
- M3: add compile-time branded types in `lib/ai/sanitize.ts` (e.g., `SanitizedText`, `SanitizedLlmPayload`) produced only by sanitize functions; `lib/ai/provider.ts` accepts only those types, so raw strings cannot reach a provider.
- Prompt payload keys must not use forbidden names (`notes`, `id`, `userId`, `clinicName`, …); use e.g. `noteSnippets`.
- Keep epoch/numeric timestamps and long numeric ids out of prompt payloads: `findPii` treats 10–13-digit numbers as phone/RRN and `assertNoPii` would throw on clean data.
- Clinic briefs (M3): when `countSuppressedReason === "active_pill_regimen"`, the deterministic summary table states the pill regimen is active (no count yet) — never "Day null", "N/A", or a blank cell.
- Sanitize backlog (M3 reviewer NIT, non-blocking): `toSanitizedLlmPayload(value: unknown)` only proves `assertNoPii` passed; consider requiring `SanitizedText` for free-text string leaves when a new caller is added.
- Sanitize backlog (M2 reviewer NITs, non-blocking): glued representative numbers (`1588-1234,1577-1234`), rare brackets (`{02}`, `<02>`, `(1588)1234`), over-redacted `원장이라서/이세요/이었다/이니까`, and pin the remaining residuals (`MS Jones`, `DR Smith`, `dr 김`, `1.1588-1234`) in the trade-off test list.
- `assertNoPii` runs on the exact payload right before every provider call. A `PiiLeakError` is handled like an LLM failure: still persist `raw_note`, return the calm fallback, log only the categories.
- `/api/parse-note` sends a sanitized "today so far" summary from the stored row (at minimum `han_yak_doses` and the prior `raw_note`). The LLM returns `han_yak_count` + `han_yak_scope` (Option A); TypeScript resolves the stored total. The mock provider must honor this, so a contract test proves stored 1 + "저녁 한약도 먹음" → 2.

## UI rules
- Every user-facing string lives in `lib/i18n/strings.ts` (ko + en).
- Zero-guilt: no red, no "late", no streak counters, no pregnancy prompts, no unchecked daily supplement lists (supplements stay inside the collapsed `+ Supplement` chip).
- Terracotta `#C78A5B` is the only warning tint. Palette: bg `#FAF9F6`, card `#FFFFFF` / border `#E8E4DC`, primary `#557163`, text `#242826` / `#68706C`.
- Tap targets ≥ 48px. Bottom nav: Today, Timeline, Briefs, Settings.
- WindowStats empty first half (1-day window) is encoded as `{ dateFrom: D, dateTo: D−1, totalDays: 0 }`; never render it as a date span.
- M4 Home header: when `daysWithoutNaturalBleed` is null (no data, or `countSuppressedReason === "active_pill_regimen"`), render only `headerRegimenLabel` — no "Day", no dash, no dangling "·".
- Pages/layouts that read the DB re-check the session themselves (shared `requirePageUser()` helper that redirects to /login); never rely on proxy alone.
- Post-login redirects use `safeNextPath()` from `lib/auth/redirect.ts` only.
- M4: production session cookie becomes `__Host-pmos_session` (Secure, Path=/, no Domain); verify the E2E browser keeps it on http://localhost.
- M4: push subscribe rejects endpoints whose host is loopback, private, or link-local (or allowlist known push services) before any web-push call.

## M4 working rules (owner, 2026-12-22)
- Strictly sequential: at most ONE active subagent (Frontend, then Reviewer, then Blind QA), with a git checkpoint between steps.
- Port 3000 belongs to the owner's live `npm run dev` preview (dev DB, 390x844 frame). Never bind 3000, never stop that server, and never run `npm run db:seed` or write to the dev DB unless the owner asks. `next build` is safe to run alongside it (Next 16 dev writes to `.next/dev`).
- Frontend builds screens in this order, running `npm run typecheck` after each: (1) shared shell (palette tokens, BottomNav, KR/EN toggle, restyled /login); (2) `/` Today; (3) `/timeline`; (4) `/briefs` (+ print CSS); (5) `/settings` + `app/manifest.ts` + `public/sw.js`.
- Any server-side Web Push sending helper must refuse redirects and send only to an allowlist of push services: `*.push.apple.com`, `fcm.googleapis.com`, `updates.push.services.mozilla.com`. Subscribe already rejects loopback/private/link-local hosts; apply the same allowlist there too.
- Brief `contentMd` is user data: render Markdown with raw HTML disabled (no `dangerouslySetInnerHTML` on unsanitized output); "Copy Markdown" copies the stored text as-is.
- M4 Reviewer focus: zero-guilt copy, tap targets >= 48px, KR/EN string completeness, header rendering when daysWithoutNaturalBleed is null (active pill regimen).

## Scope guard (V1)
No pgvector, RAG, CV/OCR, OAuth providers, Python services, or cycle/ovulation prediction ML.

## Security
- Session: HMAC-SHA256 signed cookie; HttpOnly, SameSite=Lax, Secure in production; 30-day expiry; constant-time compares.
- Login: constant-time passcode compare + ~400 ms fixed delay on failure. No DB lockout in V1; recommend APP_PASSCODE ≥ 8 chars.
- Never commit `.env.local` or any secret. Add every new env var to `.env.example` in the same change.
- Placeholder APP_PASSCODE / SESSION_SECRET values are rejected at runtime. Any gate, E2E, or QA run needs a real `.env.local` (SESSION_SECRET ≥ 32 chars).

## Tests
- Never skip, delete, or loosen an assertion to pass a gate. Fix the code or report FAIL.
- Tests never call a real LLM or external network.
- Integration tests share `pmos_tracker_test`: never run `test:integration` / `test:coverage` / `npm test` concurrently with another agent. Check `pgrep -fl vitest` first; concurrent runs produce false cross-run failures.

## Subagent report format (mandatory)
```
Status: PASS | FAIL | BLOCKED
Files Changed: exact paths
Commands Run: exact commands + pass/fail counts
Findings / Risks: one bullet per issue, or None
```

## Milestones
- [x] M1 Foundation, DB & Auth — `db:migrate` + `db:seed` clean (both scenarios); unauthenticated `/api/today` → 401; Shortcut bearer allowlist enforced
- [x] M2 Domain + unit tests — amenorrhea, stats, sanitize; boundaries 74/75/89/90; anchor most-recent rule + tie-breaks; `npm test` 100% green
- [x] M3 CRUD + LLM routes — all `/api/*` incl. `/api/logs/quick`; provider mock|gemini|ollama; contract tests green under mock; build green
- [x] M4 PWA UI + blind E2E — 4 screens, manifest/SW, KR/EN, print CSS; lint, test, build, E2E all green

Each milestone closes only after the Reviewer gate has no open BLOCKERs and the owner signs off.
