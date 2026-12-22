import { unstable_rethrow } from "next/navigation";
import type { NextRequest } from "next/server";
import { parseNoteWithLlm, type ParseNoteLlmResult } from "@/lib/ai/parseNote";
import { buildScrubContext, sanitizeDayContext, type LlmDayContext } from "@/lib/ai/sanitize";
import { requireUser } from "@/lib/auth/session";
import {
  DEFAULT_LANGUAGE,
  PARSE_NOTE_FALLBACK_MESSAGE,
  ParseNoteRequestSchema,
  type DailyLog,
  type Language,
  type ParseNoteResponse,
} from "@/lib/domain/types";
import { appendRawNote, applyParsedMerge, listRegimens } from "@/lib/server/repo";
import { jsonErrorFor, jsonOk, parseJsonBody, withApiErrors } from "../_lib/http";

const CONTEXT = "parse-note";

const fallbackResponse = (log: DailyLog, language: Language): ParseNoteResponse => ({
  status: "fallback",
  log,
  parsed: null,
  appliedFields: [],
  message: PARSE_NOTE_FALLBACK_MESSAGE[language],
});

/**
 * POST /api/parse-note — cookie (same-origin) or Shortcut bearer (SPEC §5.1).
 * 0. Load every regimen of the user and build the ScrubContext. A failure here
 *    is a plain 500 with nothing written, so a client retry cannot double-append.
 * 1. Append rawNote to the day's raw_note and commit (never lose input). An
 *    append past RAW_NOTE_STORED_MAX_CHARS → 400 validation_error, nothing written.
 * 2. Call the LLM outside any transaction, with a sanitized "today so far"
 *    built from the row as it was before step 1.
 * 3. On success, merge onto the freshly locked row in a second transaction.
 * Every failure after step 1 (context build, LLM, merge, anything unexpected)
 * answers 200 'fallback' with the calm message; the note stays saved. Logs
 * carry the stage, reason, model or error name only, never note text.
 * `existingLog` is accepted but ignored: the stored row is the merge base.
 */
export const POST = withApiErrors(CONTEXT, async (request: NextRequest) => {
  const auth = await requireUser(request, { allowBearer: true });
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, ParseNoteRequestSchema);
  if (!body.ok) return body.response;
  const { logDate, rawNote } = body.data;
  const language = body.data.language ?? DEFAULT_LANGUAGE;

  // Step 0: before any write.
  const ctx = buildScrubContext(await listRegimens(auth.userId));

  // Phase 1: committed before any LLM work. A note that would overflow the
  // stored cap is rejected with nothing written and no LLM call.
  const appended = await appendRawNote(auth.userId, logDate, rawNote);
  if (!appended.ok) return jsonErrorFor(appended.code, appended.message);
  const saved = appended.value;

  // From here on the note is saved: every failure is the calm fallback.
  let stage: "context" | "llm" | "merge" = "context";
  try {
    const dayContext: LlmDayContext | null = sanitizeDayContext(saved.previous, ctx);

    // Phase 2: outside any transaction; never throws, applies LLM_TIMEOUT_PARSE_MS.
    stage = "llm";
    const result: ParseNoteLlmResult = await parseNoteWithLlm({ rawNote, dayContext, ctx });
    if (result.status === "fallback") {
      console.warn(`[${CONTEXT}] LLM fallback: reason=${result.reason} model=${result.modelUsed}`);
      return jsonOk<ParseNoteResponse>(fallbackResponse(saved.log, language));
    }

    // Phase 3: merge onto the freshly locked row.
    stage = "merge";
    const merged = await applyParsedMerge(auth.userId, logDate, result.parsed);
    return jsonOk<ParseNoteResponse>({
      status: "parsed",
      log: merged.log,
      parsed: result.parsed,
      appliedFields: merged.appliedFields,
      message: null,
    });
  } catch (err) {
    unstable_rethrow(err);
    const name = err instanceof Error ? err.name : typeof err;
    console.error(`[${CONTEXT}] LLM fallback: reason=${stage}_failed (${name}); note kept`);
    return jsonOk<ParseNoteResponse>(fallbackResponse(saved.log, language));
  }
});
