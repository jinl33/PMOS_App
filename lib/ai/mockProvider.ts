/**
 * Deterministic, offline LLM stand-in (LLM_PROVIDER=mock; every automated test).
 *
 * parse_note: a rule-based extractor over the SANITIZED note implementing the
 * SPEC §5.1 mapping hints in Korean, English and mixed notes. Like the real
 * prompt contract it classifies only: han_yak_count is the number of pouches
 * the note itself mentions and han_yak_scope says whether that is the day's
 * total or an addition. `todaySoFar` is accepted as context and never added
 * to anything (TypeScript's resolveHanYakDoses does the arithmetic), so stored
 * 1 + "저녁 한약도 먹음" → { count 1, additional } → merged 2.
 *
 * weekly_brief / clinic_brief: a structured selection (SPEC §5.2, v5), never
 * text: up to three observations derived deterministically from the payload
 * (the first moved marker, the calm-tie energy leaning, a snippet theme, the
 * first supplement name; the order depends on the brief kind) that pass
 * generateBrief's cross-check, plus a closing. TypeScript renders the text.
 *
 * Unknown tasks or malformed payloads yield `{}`, which fails schema
 * validation (invalid_output), as a confused real model would.
 */
import { z } from "zod";
import type { ParsedNote } from "../domain/types";
import { TREND_MARKERS, trendChoice, type BriefSelection, type Closing, type NoteTheme, type Observation } from "./briefText";
import type { LlmJsonRequest, LlmProvider } from "./provider";

export const MOCK_MODEL = "mock-v1";

/* ------------------------------------------------------------------ */
/* parse_note                                                          */
/* ------------------------------------------------------------------ */

/** Clause boundaries: 한약 count/scope and supplement negation are read per clause. */
const CLAUSE_SPLIT = /[,.;!?\n·]|그리고|그런데|근데|하지만/u;

const HAN_YAK_WORD = /한약|탕약|herbal|han\s?-?yak|pouch|파우치/iu;
const POUCH_COUNTER = /(?:\d+|하나|한|둘|두|셋|세)\s?(?:포|봉|팩)(?![가-힣]{2})/u;
const TAKE_VERB = /먹|복용|마셨|마심|마시|챙겨|\btook\b|\btake|\bhad\b|drank|drink/iu;

/** "못 먹음", "none today", "skipped" → 0, day_total. */
const HAN_YAK_ZERO =
  /못\s?먹|안\s?먹|못\s?챙|안\s?챙|건너뛰|걸렀|거름|skip(?:ped)?\b|didn'?t\s+take|did\s+not\s+take|no\s+(?:herbal|han\s?yak|pouch|한약)|\bnone\b/iu;
/** "두 번 다", "둘 다", "both" → 2, day_total. */
const HAN_YAK_BOTH = /(?:두|2)\s?(?:번|포|봉)\s?(?:다|모두)|둘\s?다|\bboth\b|all\s+(?:two|2)\b/iu;
/** "만" / "only" → day_total. */
const HAN_YAK_ONLY = /\bonly\b|(?:한약|탕약|포|봉|팩|번|아침|점심|저녁|밤|하나)만(?![가-힣])/iu;
/** "도", "더", "또", "too", "also", "another" → additional. Plain mentions are additional too. */
const HAN_YAK_ADDITIONAL =
  /(?:한약|탕약|포|봉|팩|아침|점심|저녁|밤)도(?![가-힣])|(?:^|\s)(?:더|또)(?=\s|$|먹)|\b(?:too|also|another|extra|more|again|additional)\b/iu;

const COUNT_WORDS: Record<string, number> = { 한: 1, 하나: 1, 두: 2, 둘: 2, 세: 3, 셋: 3, one: 1, a: 1, two: 2, three: 3 };
const EXPLICIT_COUNT =
  /(\d+|하나|한|둘|두|셋|세)\s?(?:포|봉|팩|번|회)|\b(\d+|one|two|three|a)\s+(?:(?:more|extra|herbal|morning|evening|night)\s+)?(?:pouch(?:es)?|packets?|sachets?|doses?)\b/iu;
/** Dose-time slots; with no explicit number, the count is how many slots the 한약 text names (min 1). */
const DOSE_TIME_SLOTS: readonly RegExp[] = [
  /아침|\bmorning\b/iu,
  /점심|\b(?:lunch|noon|midday)\b/iu,
  /저녁|\bevening\b/iu,
  /밤|자기\s?전|취침\s?전|\b(?:night|bedtime)\b/iu,
];

function hanYakFromNote(clauses: readonly string[]): Pick<ParsedNote, "han_yak_count" | "han_yak_scope"> {
  const text = clauses.filter((c) => HAN_YAK_WORD.test(c) || POUCH_COUNTER.test(c)).join(" ");
  const none = { han_yak_count: null, han_yak_scope: null };
  if (text === "") return none;
  if (HAN_YAK_ZERO.test(text)) return { han_yak_count: 0, han_yak_scope: "day_total" };
  if (HAN_YAK_BOTH.test(text)) return { han_yak_count: 2, han_yak_scope: "day_total" };
  // A bare mention ("한약 택배 도착") is not a dose; "만/only" and "도/too" imply one.
  const additional = HAN_YAK_ADDITIONAL.test(text);
  const only = HAN_YAK_ONLY.test(text);
  if (!TAKE_VERB.test(text) && !additional && !only) return none;
  const explicit = EXPLICIT_COUNT.exec(text);
  const word = explicit ? (explicit[1] ?? explicit[2]).toLowerCase() : null;
  const count =
    word !== null
      ? (COUNT_WORDS[word] ?? Number(word))
      : Math.max(1, DOSE_TIME_SLOTS.filter((slot) => slot.test(text)).length);
  // An explicit addition ("도/더/too/another") outranks "만/only"; a plain
  // "took 1 pouch" (neither) is an addition as well (SPEC §5.1 hint).
  if (additional || !only) {
    return { han_yak_count: count, han_yak_scope: "additional" };
  }
  return { han_yak_count: count, han_yak_scope: "day_total" };
}

const ENERGY_LOW = /피곤|지침|지쳤|지친|기운\s?(?:이\s?)?없|무기력|힘들|녹초|exhaust|tired|fatigue|worn\s?out|drained|low\s+energy|sluggish/iu;
const ENERGY_GOOD_STRONG =
  /컨디션\s?(?:이\s?)?(?:좋|굿|good|great|최고)|기운\s?(?:이\s?)?(?:나|넘)|상쾌|개운|활력|energetic|energized|(?:good|great|lots\s+of)\s+energy/iu;
const ENERGY_GOOD_WEAK = /feel(?:ing|s)?\s+(?:great|good)/iu;
const ENERGY_STEADY_STRONG = /컨디션\s?(?:은\s?|이\s?)?(?:괜찮|보통|그럭저럭|무난)/u;
const ENERGY_STEADY_WEAK = /괜찮|그럭저럭|무난|\bsteady\b|so-so|not\s+bad|feel(?:ing|s)?\s+(?:ok|okay|fine|alright)/iu;
/** Generic "괜찮/feel good" inside a body-signal clause describes that signal, not energy. */
const BODY_CONTEXT = /속|소화|배|잠|수면|손발|digest|stomach|belly|sleep|slept|hands|feet/iu;

function energyFromNote(clauses: readonly string[]): ParsedNote["energy_level"] {
  const general = clauses.filter((c) => !BODY_CONTEXT.test(c));
  if (clauses.some((c) => ENERGY_LOW.test(c))) return 1;
  if (clauses.some((c) => ENERGY_GOOD_STRONG.test(c)) || general.some((c) => ENERGY_GOOD_WEAK.test(c))) return 3;
  if (clauses.some((c) => ENERGY_STEADY_STRONG.test(c)) || general.some((c) => ENERGY_STEADY_WEAK.test(c))) return 2;
  return null;
}

/** [pattern, value] pairs, first match wins per key. */
type SignalRules<V> = ReadonlyArray<readonly [RegExp, V]>;
const firstMatch = <V>(text: string, rules: SignalRules<V>): V | null => {
  for (const [re, value] of rules) if (re.test(text)) return value;
  return null;
};

const COLD_HANDS_FEET: SignalRules<boolean> = [
  [/손발[이은가]?\s?(?:덜|안|따뜻|따듯|괜찮)|warm\s+(?:hands|feet)|(?:hands|feet)\s+(?:(?:were|are|felt|feel|feeling)\s+)?warm/iu, false],
  [/손발[이은가]?\s?(?:차|시리|시림|냉|얼음)|수족\s?냉|cold\s+(?:hands|feet)|(?:hands|feet)\s+(?:(?:were|are|felt|feel|feeling)\s+)?(?:cold|freezing|icy)/iu, true],
];
const LOWER_ABDOMEN_COLD: SignalRules<boolean> = [
  [/아랫배[가는이]?\s?(?:따뜻|따듯|안\s?차|덜\s?차)|warm\s+(?:lower\s+)?(?:belly|abdomen|tummy)/iu, false],
  [
    /아랫배[가는이]?\s?(?:차|냉|시리|서늘)|배[가는]?\s?차가|cold\s+(?:lower\s+)?(?:belly|abdomen|tummy)|(?:belly|abdomen|tummy)\s+(?:(?:was|is|felt|feels|feeling)\s+)?cold/iu,
    true,
  ],
];
/** "더부룩" / "소화 안됨" → digestion poor AND bloating (SPEC §5.1 hint). */
const DIGESTION_POOR_BLOATED = /더부룩|소화\s?(?:가\s?)?(?:잘\s?)?안/u;
const DIGESTION: SignalRules<"poor" | "good"> = [
  [DIGESTION_POOR_BLOATED, "poor"],
  [/체했|체함|체기|indigestion|poor\s+digestion|digestion\s+(?:was\s+|is\s+)?(?:bad|poor)|upset\s+stomach|stomach\s+(?:was\s+|is\s+)?upset/iu, "poor"],
  [/속\s?(?:이\s?)?편|소화\s?(?:가\s?)?(?:잘|굿|good|괜찮)|good\s+digestion|digestion\s+(?:was\s+|is\s+)?(?:good|great|fine)|stomach\s+(?:felt\s+|feels\s+)?(?:good|settled|fine)/iu, "good"],
];
const BLOATING: SignalRules<boolean> = [
  [DIGESTION_POOR_BLOATED, true],
  [/bloat|배\s?(?:가\s?)?빵빵|가스\s?(?:가\s?)?(?:차|많)|복부\s?팽만/iu, true],
];
const SLEEP: SignalRules<"poor" | "ok" | "good"> = [
  [/잠[을이]?\s?(?:설|못|안\s?와)|못\s?잤|불면|뒤척|자주\s?깼|slept\s+(?:badly|poorly)|(?:poor|bad)\s+sleep|couldn'?t\s+sleep|insomnia|restless\s+night/iu, "poor"],
  [/그럭저럭\s?잤|slept\s+(?:ok|okay|fine|alright)/iu, "ok"],
  [/푹\s?잤|잘\s?잤|숙면|꿀잠|잠[을도이]?\s?(?:푹|잘)|slept\s+(?:well|great|soundly)|good\s+(?:sleep|night'?s\s+sleep)|sleep\s+(?:was\s+)?good/iu, "good"],
];
const PELVIC_TWINGE: SignalRules<boolean> = [[/찌릿|콕콕|쿡쿡|twinge|pelvic\s+(?:pain|ache)/iu, true]];
const ACNE_FLARE: SignalRules<boolean> = [[/여드름|뾰루지|트러블|acne|break\s?-?outs?|pimple|\bzits?\b/iu, true]];

/** Most specific first: a stated bleed outranks spotting, which outranks cramps. */
const CYCLE_SIGNAL: SignalRules<Exclude<ParsedNote["cycle_signal"], null | undefined>> = [
  [/생리\s?(?:를\s?)?(?:시작|함|했|중|나옴|터짐)|got\s+my\s+period|period\s+(?:started|came|arrived)|(?:started|on)\s+my\s+period/iu, "natural_period"],
  [/소퇴성|withdrawal\s+(?:bleed|bleeding)/iu, "withdrawal_bleed"],
  [/부정\s?출혈|소량\s?(?:의\s?)?출혈|갈색\s?(?:혈|분비물)|피\s?(?:가\s?)?비침|spotting|spotted|light\s+bleeding/iu, "spotting"],
  // Cramps only when cramping/pain is described; a twinge alone leaves cycle_signal null.
  [/생리통|복통|cramp|period\s+pain/iu, "cramps"],
  [
    /(?:아랫배|배|복부|자궁|골반|pelvic|pelvis|belly|abdomen|abdominal|tummy)[^,.;!?\n]{0,20}(?:아프|아픔|아팠|통증|쑤시|쑤심|쥐어|당기|pain|ache|aching|hurt|sore)/iu,
    "cramps",
  ],
];

const SUPPLEMENTS: ReadonlyArray<readonly [string, RegExp]> = [
  ["Inositol", /inositol|이노시톨/iu],
  ["Vitamin D", /vitamin\s?d(?![a-z])|vit\.?\s?d(?![a-z])|비타민\s?(?:d|디)(?![a-z])/iu],
  ["Magnesium", /magnesium|마그네슘/iu],
  ["Omega-3", /omega[\s-]?3|오메가\s?-?3|fish\s+oil/iu],
  ["Iron", /\biron\b|철분/iu],
  ["Folic Acid", /folic\s+acid|folate|엽산/iu],
];
const SUPPLEMENT_NEGATION = /안\s?먹|못\s?먹|skip|didn'?t|did\s+not|forgot|깜빡|\bno\b/iu;

/** Known supplements mentioned in a non-negated clause, in order of first mention. */
function supplementsFromNote(note: string, clauses: readonly string[]): string[] {
  const found: Array<{ name: string; at: number }> = [];
  for (const [name, re] of SUPPLEMENTS) {
    const taken = clauses.some((c) => re.test(c) && !SUPPLEMENT_NEGATION.test(c));
    if (taken) found.push({ name, at: note.search(re) });
  }
  return found.sort((a, b) => a.at - b.at).map((s) => s.name);
}

/** Rule-based SPEC §5.1 extraction. Unmentioned fields are null; never guesses. */
export function mockParseNote(note: string): ParsedNote {
  const clauses = note
    .split(CLAUSE_SPLIT)
    .map((c) => c.trim())
    .filter((c) => c !== "");
  const whole = clauses.join(" ");
  return {
    ...hanYakFromNote(clauses),
    cycle_signal: firstMatch(whole, CYCLE_SIGNAL),
    energy_level: energyFromNote(clauses),
    body_signals: {
      cold_hands_feet: firstMatch(whole, COLD_HANDS_FEET),
      lower_abdomen_cold: firstMatch(whole, LOWER_ABDOMEN_COLD),
      digestion: firstMatch(whole, DIGESTION),
      sleep: firstMatch(whole, SLEEP),
      bloating: firstMatch(whole, BLOATING),
      pelvic_twinge: firstMatch(whole, PELVIC_TWINGE),
      acne_flare: firstMatch(whole, ACNE_FLARE),
    },
    supplements_taken: supplementsFromNote(whole, clauses),
    confidence_note: null,
  };
}

/* ------------------------------------------------------------------ */
/* briefs                                                              */
/* ------------------------------------------------------------------ */

const NullableRate = z.number().nullable();
const MockBriefPayloadSchema = z.object({
  kind: z.enum(["weekly_reflection", "hanuiwon_visit", "obgyn_visit"]),
  stats: z.object({
    energyDistribution: z.object({ low: z.number(), steady: z.number(), good: z.number() }),
    rateDelta: z.object({
      coldHandsFeet: NullableRate,
      lowerAbdomenCold: NullableRate,
      digestionGood: NullableRate,
      sleepGood: NullableRate,
      bloating: NullableRate,
      pelvicTwinge: NullableRate,
    }),
  }),
  choices: z.object({ supplementNames: z.array(z.string()) }),
  noteSnippets: z.array(z.string()),
});
type MockBriefPayload = z.infer<typeof MockBriefPayloadSchema>;

/** Theme cues in sanitized snippets (Korean, English, mixed); the first rule that matches any snippet wins. */
const THEME_CUES: ReadonlyArray<readonly [RegExp, NoteTheme]> = [
  [/푹\s?잤|숙면|잘\s?잤|slept\s+well|restful|deep\s+sleep/iu, "restful_sleep"],
  [/잠[을이]?\s?(?:설|못|안\s?와)|못\s?잤|뒤척|깼|slept\s+(?:badly|poorly)|restless/iu, "lighter_sleep"],
  [/속\s?편|소화\s?(?:잘|좋|편)|digestion\s+(?:good|easy|fine)/iu, "easier_digestion"],
  [/더부룩|소화\s?안|체한|bloat/iu, "heavier_digestion"],
  [/손발[이은]?\s?따뜻|warm\s+hands/iu, "warmer_hands"],
  [/손발[이은]?\s?(?:차|찼|시려)|수족냉증|cold\s+hands/iu, "colder_hands"],
  [/피곤|지침|기운\s?없|tired|exhausted|fatigue/iu, "lower_energy"],
  [/컨디션\s?좋|기운\s?(?:좋|나)|good\s+energy|energetic/iu, "steadier_energy"],
  [/바빴|바쁨|바쁜|야근|busy/iu, "busier_days"],
  [/산책|걷기|요가|스트레칭|walk|yoga|stretch/iu, "gentle_movement"],
  [/따뜻한\s?(?:식사|밥|국|차|물)|warm\s+(?:meal|soup|tea|drink)/iu, "warm_meals"],
  [/편안|여유|calm|relaxed/iu, "calmer_days"],
];

/** Observation preference per kind (the first MAX of the available ones are selected). */
const MOCK_ORDER: Record<MockBriefPayload["kind"], ReadonlyArray<Observation["kind"]>> = {
  weekly_reflection: ["trend", "energy", "note_theme", "supplement_logged"],
  hanuiwon_visit: ["trend", "note_theme", "energy", "supplement_logged"],
  obgyn_visit: ["trend", "supplement_logged", "energy", "note_theme"],
};

function mockObservation(kind: Observation["kind"], payload: MockBriefPayload): Observation | null {
  const { stats, choices, noteSnippets } = payload;
  switch (kind) {
    case "trend": {
      // The first marker that moved; otherwise the first one that held steady.
      const known = TREND_MARKERS.flatMap((marker) => {
        const direction = trendChoice(stats.rateDelta[marker]);
        return direction === null ? [] : [{ kind, marker, direction }];
      });
      return known.find((o) => o.direction !== "about_the_same") ?? known[0] ?? null;
    }
    case "energy": {
      const { low, steady, good } = stats.energyDistribution;
      if (low + steady + good === 0) return null;
      // Ties resolve toward the calmer reading: steady, then good, then low.
      return { kind, leaning: steady >= good && steady >= low ? "steady" : good >= low ? "good" : "low" };
    }
    case "note_theme": {
      if (noteSnippets.length === 0) return null;
      const cue = THEME_CUES.find(([re]) => noteSnippets.some((snippet) => re.test(snippet)));
      return { kind, theme: cue === undefined ? "everyday_moments" : cue[1] };
    }
    case "supplement_logged": {
      const [name] = choices.supplementNames;
      return name === undefined ? null : { kind, name };
    }
  }
}

/**
 * Deterministic structured selection from the payload (no free text): up to
 * three observations that pass the TypeScript cross-check, in a per-kind
 * order, plus a closing that follows the energy leaning. null for an
 * unreadable payload; `{ observations: [] }` (a schema failure) when the
 * payload offers nothing to select.
 */
export function mockBriefSelection(rawPayload: unknown): BriefSelection | null {
  const parsed = MockBriefPayloadSchema.safeParse(rawPayload);
  if (!parsed.success) return null;
  const payload = parsed.data;
  const observations = MOCK_ORDER[payload.kind]
    .map((kind) => mockObservation(kind, payload))
    .filter((o): o is Observation => o !== null)
    .slice(0, 3);
  const energy = observations.find((o) => o.kind === "energy");
  const closing: Closing = energy === undefined ? "thank_you" : energy.leaning === "low" ? "be_gentle" : "gentle_pace";
  return { observations, closing };
}

/* ------------------------------------------------------------------ */
/* Provider                                                            */
/* ------------------------------------------------------------------ */

function readPayload(req: LlmJsonRequest): Record<string, unknown> {
  const value: unknown = JSON.parse(req.payload.json);
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function createMockProvider(): LlmProvider {
  return {
    name: "mock",
    model: MOCK_MODEL,
    async generateJson(req) {
      const payload = readPayload(req);
      if (req.task === "parse_note") {
        // todaySoFar (payload.todaySoFar) is context only: never read for counts.
        return mockParseNote(typeof payload.note === "string" ? payload.note : "");
      }
      if (req.task === "weekly_brief" || req.task === "clinic_brief") {
        return mockBriefSelection(payload) ?? {};
      }
      return {};
    },
  };
}
