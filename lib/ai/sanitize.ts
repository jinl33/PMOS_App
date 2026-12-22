/**
 * PII scrubber for every LLM payload (SPEC §4.3, AGENTS.md "LLM rules").
 *
 * Pure and deterministic: no env, clock, network, or randomness.
 *
 * Every public function takes a REQUIRED ScrubContext, so callers cannot forget
 * the user's stored clinic names: build it with buildScrubContext(regimens), or
 * pass `{}` when no names apply.
 *
 * M3 prompt payloads must never use a key from FORBIDDEN_PAYLOAD_KEYS. In
 * particular `notes` is forbidden (regimens.notes is never sent): name raw-note
 * excerpts e.g. `noteSnippets`. findPii/assertNoPii reject forbidden keys.
 *
 * Pipeline (scrubText):
 *  0. Normalize:
 *     - strip Unicode format chars (\p{Cf}: zero-width space/joiner, BOM, bidi
 *       controls, soft hyphen); NFC (recomposes decomposed Hangul);
 *     - full-width ASCII, small-form variants and math alphanumerics → ASCII
 *       (targeted NFKC); every other Unicode decimal digit (Arabic-Indic,
 *       Extended Arabic-Indic, …) and single circled digits (⓪ ①–⑨ ⓿ ⓵–⓽ ❶–❾
 *       ➀–➈ ➊–➒) → ASCII digits; ⑩–⑳ are left alone (ambiguous);
 *     - apostrophes ’ ‘ ʼ ′ → ', dashes ‐ ‑ ‒ – — ― − → -, ㅡ between digits → -,
 *       space separators → " ".
 *     Full-string NFKC is NOT used: it rewrites Hangul compatibility jamo
 *     ("ㅠ", "ㅋ") and units ("㎏", "℃") that are ordinary health-note text.
 *  1. URLs → [link]   2. emails → [email]   3. ctx clinic/person names
 *  4. UUIDs / RRNs → [id]   5. phones   6. KR/US addresses
 *  7. facility names → [clinic]   8. titled person names → [person]
 *  Region/district/neighborhood words directly before an [address] are folded
 *  into it, and adjacent [address] placeholders are merged.
 *
 * Placeholders are never re-matched: while rules run, each placeholder is a
 * single Private Use Area character (U+E000–U+E006) that no name/number/address
 * pattern can match (only a URL path may absorb a directly attached one), and
 * the whole pipeline repeats until a fixed point, so
 * scrubText(scrubText(x)) === scrubText(x). Input characters in the reserved
 * range U+E000–U+E00F are dropped during normalization.
 *
 * Linear time: separators between digit groups use the non-overlapping form
 * (?:\s*[-.]\s*|\s+)? so long whitespace runs never cause quadratic backtracking.
 *
 * Heuristic trade-offs (facility and person rules) are documented next to
 * their word lists. findPii reports high-precision categories only; it never
 * returns matched values.
 */
import { RAW_NOTE_MAX_CHARS } from "../domain/types";
import type {
  BodySignals,
  CycleSignal,
  DailyLog,
  Regimen,
  RegimenSummary,
  WindowStats,
} from "../domain/types";

/* ------------------------------------------------------------------ */
/* Public contract                                                     */
/* ------------------------------------------------------------------ */

export const PLACEHOLDERS = {
  clinic: "[clinic]",
  person: "[person]",
  phone: "[phone]",
  email: "[email]",
  address: "[address]",
  id: "[id]",
  link: "[link]",
} as const;

/**
 * Compile-time brands (AGENTS.md M3). Only this module produces them, so a raw
 * string or a hand-built object can never reach lib/ai/provider.ts. The brand
 * symbol exists only at the type level: values stay plain strings / objects.
 */
declare const SANITIZED: unique symbol;
/** Text that went through scrubText / sanitizeNote / sanitizeNoteSnippet. Still assignable to string. */
export type SanitizedText = string & { readonly [SANITIZED]: "text" };
/** Canonical JSON (sorted keys, JSON round-trip) that passed assertNoPii. Built only by toSanitizedLlmPayload. */
export interface SanitizedLlmPayload {
  readonly [SANITIZED]: "payload";
  readonly json: string;
}

const asSanitized = (text: string) => text as SanitizedText;

export interface ScrubContext {
  /** Exact strings always redacted as [clinic] (e.g., regimens.clinic_name values). */
  clinicNames?: readonly string[];
  /** Exact strings always redacted as [person] (future: user/partner/doctor names). */
  personNames?: readonly string[];
}

/** Value-free categories reported by findPii (plus "forbidden_key:<keyName>"). */
export type PiiCategory =
  | "email"
  | "phone"
  | "uuid"
  | "rrn"
  | "link"
  | "known_clinic"
  | "known_person"
  | "address";

/**
 * Keys that must never appear anywhere in an LLM payload. M3 prompt builders
 * must not use `notes` for note excerpts; use e.g. `noteSnippets`.
 */
export const FORBIDDEN_PAYLOAD_KEYS = [
  "id",
  "userId",
  "user_id",
  "clinicName",
  "clinic_name",
  "notes",
  "endpoint",
  "p256dh",
  "auth",
] as const;

/** LLM-safe "today so far" for /api/parse-note (SPEC §5.1). No dates/timestamps/ids/llmParsedJson/userVerified. */
export interface LlmDayContext {
  hanYakDoses: number | null;
  cycleSignal: CycleSignal;
  energyLevel: number | null;
  /** mood scrubbed; unknown keys dropped. */
  bodySignals: BodySignals;
  /** each entry scrubbed. */
  supplementsTaken: SanitizedText[];
  /** rawNote via sanitizeNote; null if empty. */
  priorNote: SanitizedText | null;
}

/** Thrown by assertNoPii. The message lists categories only, never values. */
export class PiiLeakError extends Error {
  readonly categories: string[];

  constructor(categories: readonly string[]) {
    super(`PII detected in LLM payload: ${categories.join(", ")}`);
    this.name = "PiiLeakError";
    this.categories = [...categories];
  }
}

/* ------------------------------------------------------------------ */
/* Normalization                                                       */
/* ------------------------------------------------------------------ */

const FORMAT_CHARS = /\p{Cf}/gu;
/** Reserved for internal placeholder tokens (see TOKEN). */
const RESERVED_CHARS = /[\uE000-\uE00F]/gu;
/** Full-width ASCII, small-form variants, mathematical alphanumerics. */
const COMPAT_FORMS = /[\uFE50-\uFE6B\uFF01-\uFF5E]|[\u{1D400}-\u{1D7FF}]/gu;
const NON_ASCII_DIGIT = /(?![0-9])\p{Nd}/gu;
const DECIMAL_DIGIT = /^\p{Nd}$/u;
/** [first code point, its digit value, count] for single circled/dingbat digits. */
const CIRCLED_DIGIT_RUNS: ReadonlyArray<readonly [number, number, number]> = [
  [0x24ea, 0, 1], // ⓪
  [0x24ff, 0, 1], // ⓿
  [0x2460, 1, 9], // ①–⑨
  [0x24f5, 1, 9], // ⓵–⓽
  [0x2776, 1, 9], // ❶–❾
  [0x2780, 1, 9], // ➀–➈
  [0x278a, 1, 9], // ➊–➒
];
const CIRCLED_DIGITS = new Map<string, string>(
  CIRCLED_DIGIT_RUNS.flatMap(([first, value, count]) =>
    Array.from({ length: count }, (_, i): [string, string] => [String.fromCodePoint(first + i), String(value + i)]),
  ),
);
const CIRCLED_DIGIT_RE = new RegExp(`[${[...CIRCLED_DIGITS.keys()].join("")}]`, "gu");
const APOSTROPHES = /[\u2018\u2019\u02BC\u2032]/gu;
const DASH_VARIANTS = /[\u2010-\u2015\u2212]/gu;
/** Hangul vowel ㅡ typed as a dash, only between digits ("010ㅡ1234ㅡ5678"); never elsewhere. */
const HANGUL_EU_DASH = /(?<=\d)\u3161(?=\d)/gu;
const SPACE_SEPARATORS = /\p{Zs}/gu;

/**
 * Unicode encodes every decimal digit (\p{Nd}) in a contiguous run of ten
 * (0–9), so a digit's value is its offset from the start of its run.
 */
function toAsciiDigit(digit: string): string {
  const cp = digit.codePointAt(0) as number;
  let start = cp;
  while (DECIMAL_DIGIT.test(String.fromCodePoint(start - 1))) start -= 1;
  return String((cp - start) % 10);
}

function normalizeText(text: string): string {
  return text
    .replace(FORMAT_CHARS, "")
    .replace(RESERVED_CHARS, "")
    .normalize("NFC")
    .replace(COMPAT_FORMS, (c) => c.normalize("NFKC"))
    .replace(NON_ASCII_DIGIT, toAsciiDigit)
    .replace(CIRCLED_DIGIT_RE, (c) => CIRCLED_DIGITS.get(c) as string)
    .replace(APOSTROPHES, "'")
    .replace(DASH_VARIANTS, "-")
    .replace(HANGUL_EU_DASH, "-")
    .replace(SPACE_SEPARATORS, " ");
}

/* ------------------------------------------------------------------ */
/* Placeholder protection                                              */
/* ------------------------------------------------------------------ */

type PlaceholderKind = keyof typeof PLACEHOLDERS;
const PLACEHOLDER_KINDS = Object.keys(PLACEHOLDERS) as PlaceholderKind[];

/** One-character stand-ins for placeholders while rules run (never matched by any rule). */
const TOKEN: Record<PlaceholderKind, string> = {
  clinic: "\uE000",
  person: "\uE001",
  phone: "\uE002",
  email: "\uE003",
  address: "\uE004",
  id: "\uE005",
  link: "\uE006",
};
const PLACEHOLDER_BY_TOKEN: Record<string, string> = Object.fromEntries(
  PLACEHOLDER_KINDS.map((kind) => [TOKEN[kind], PLACEHOLDERS[kind]]),
);
const MASK_RE = new RegExp(`\\[(${PLACEHOLDER_KINDS.join("|")})\\]`, "gu");
const UNMASK_RE = /[\uE000-\uE006]/gu;
const mask = (text: string) => text.replace(MASK_RE, (_m, kind: PlaceholderKind) => TOKEN[kind]);
const unmask = (text: string) => text.replace(UNMASK_RE, (token) => PLACEHOLDER_BY_TOKEN[token]);

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* ------------------------------------------------------------------ */
/* Known names from context                                            */
/* ------------------------------------------------------------------ */

interface CompiledContext {
  clinic: RegExp | null;
  person: RegExp | null;
}

/**
 * Names shorter than this (after removing separators) are ignored: a one-letter
 * "name" would erase ordinary text (e.g., "한" inside every "한약").
 */
const MIN_KNOWN_NAME_CHARS = 2;
const ASCII_ALNUM = /^[A-Za-z0-9]$/;
/**
 * Optional separators inside a known name: whitespace and the punctuation
 * people (and iOS smart punctuation) put between words ("가상-테스트·한의원",
 * "가상_테스트_한의원", "St. Mary’s").
 */
const NAME_SEPARATOR = "[-_.·・/'\u2019\\s]";
const NAME_SEPARATOR_RUN = new RegExp(`${NAME_SEPARATOR}+`, "gu");

/** Separator-free comparison key shared by dedupe and pattern building. */
const nameKey = (name: string) => normalizeText(name).replace(NAME_SEPARATOR_RUN, "");

function compileNames(names: readonly string[] | undefined): RegExp | null {
  const patterns = new Map<string, number>();
  for (const name of names ?? []) {
    const chars = Array.from(nameKey(name));
    if (chars.length < MIN_KNOWN_NAME_CHARS) continue;
    const body = chars.map(escapeRegExp).join(`${NAME_SEPARATOR}*`);
    // ASCII word edges get word boundaries ("Ann" must not hit "Annual"); Hangul
    // edges do not, because Korean particles attach directly ("…한의원에서").
    const lead = ASCII_ALNUM.test(chars[0]) ? "(?<![A-Za-z0-9])" : "";
    const tail = ASCII_ALNUM.test(chars[chars.length - 1]) ? "(?![A-Za-z0-9])" : "";
    patterns.set(lead + body + tail, chars.length);
  }
  if (patterns.size === 0) return null;
  const longestFirst = [...patterns.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => p);
  return new RegExp(longestFirst.join("|"), "giu");
}

function compileContext(ctx: ScrubContext): CompiledContext {
  return { clinic: compileNames(ctx.clinicNames), person: compileNames(ctx.personNames) };
}

/* ------------------------------------------------------------------ */
/* Rule building blocks                                                */
/* ------------------------------------------------------------------ */

type Rule = {
  /** findPii category, or null for heuristic rules that only scrub. */
  category: PiiCategory | null;
  /** The rule's pattern, when it is a single regex (used to keep note cuts outside matches). */
  re?: RegExp;
  /** Runs on masked text (placeholders are TOKEN characters). */
  apply: (text: string, ctx: CompiledContext) => string;
};

type Replacer = (match: string, ...groups: string[]) => string;

const regexRule = (category: PiiCategory | null, re: RegExp, replacement: string | Replacer): Rule => ({
  category,
  re,
  apply: (s) => (typeof replacement === "string" ? s.replace(re, replacement) : s.replace(re, replacement)),
});

/* 1. Links ---------------------------------------------------------- */

const URL_RE = /(?<![A-Za-z0-9])(?:https?:\/\/|www\.)[^\s<>"'`]+/giu;
const BARE_DOMAIN_RE =
  /(?<![\w@./-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|kr|me|io|ly|co|gl|app|info|biz|ai|dev|link|page|site|xyz|us|uk|jp)(?![\w@-])(?:\/[^\s<>"'`]*)?/giu;
const TRAILING_PUNCT = /[.,;:!?)\]}'"]+$/u;
/** "(see https://x.kr/a)." → "(see [link])." — sentence punctuation stays outside. */
const linkReplacer = (match: string) => TOKEN.link + match.slice(match.replace(TRAILING_PUNCT, "").length);

/* 2. Emails --------------------------------------------------------- */

const EMAIL_RE = /(?<![\w.%+-])[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?![\w-])/giu;

/* 4. Ids ------------------------------------------------------------ */

const UUID_RE = /(?<![0-9a-z])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-z])/giu;
/** Hyphenless 32-hex ids (UUIDs, tokens). */
const HEX32_RE = /(?<![0-9a-z])[0-9a-f]{32}(?![0-9a-z])/giu;
/** Korean RRN; gender digit 1–8 also covers foreigner registration numbers (5–8). */
const RRN_RE = /(?<!\d)\d{6}[-\s]?[1-8]\d{6}(?!\d)/gu;

/* 5. Phones --------------------------------------------------------- */

const US_STATES =
  "AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC|PR";
/**
 * Between digit groups: one punctuation mark with optional spaces around it, or
 * spaces. The two alternatives never overlap, so long whitespace runs stay linear.
 */
const GROUP_SEP = "(?:\\s*[-.·・]\\s*|\\s+)";
const KO_SEP = `${GROUP_SEP}?`;
/** A US "ST 02115-1234" ZIP+4 is not a Seoul landline. */
const NOT_AFTER_US_STATE = `(?<!,\\s?(?:${US_STATES})\\s)`;
/** +82 (or "82-" without the plus), then the domestic prefix with optional (0) / parentheses. */
const PLUS82_RE = new RegExp(
  `(?<![\\w+])(?:\\+82${KO_SEP}|82${GROUP_SEP})(?:\\(0\\)${KO_SEP})?\\(?0?(?:1[016789]|2|[3-6]\\d|70|80)\\)?` +
    `${KO_SEP}\\d{3,4}${KO_SEP}\\d{4}(?!\\d)`,
  "gu",
);
/** Optional bracket around a Korean prefix, with optional inner spaces: "(02)", "( 010 )", "[02]", "【02】", "02)". */
const KO_OPEN = "(?:[(\\[【]\\s*)?";
const KO_CLOSE = "(?:\\s*[)\\]】])?";
/** Mobile 01X with an optional bracketed prefix: "(010) 9876-5432", "(010)-1234-5678". */
const KO_MOBILE_RE = new RegExp(
  `(?<![\\d+])${NOT_AFTER_US_STATE}${KO_OPEN}01[016789]${KO_CLOSE}${KO_SEP}\\d{3,4}${KO_SEP}\\d{4}(?!\\d)`,
  "gu",
);
/**
 * Mobile 01X-XXXX-XXXX written with "/", "_" or "~" (the same mark both times).
 * Only this mobile shape: dates ("12/01", "2026/12/01") and ranges ("1~2번") stay text.
 */
const KO_MOBILE_ALT_SEP_RE = /(?<![\d+/_~])01[016789]([/_~])\d{3,4}\1\d{4}(?![\d/_~])/gu;
/** Landline/VoIP/toll-free/safe numbers (02, 0[3-6]X, 070, 080, 050X), optionally bracketed: "(02) 555-1234", "031)1234-5678". */
const KO_LANDLINE_RE = new RegExp(
  `(?<![\\d+])${NOT_AFTER_US_STATE}${KO_OPEN}0(?:2|50\\d|[3-6]\\d|70|80)${KO_CLOSE}${KO_SEP}\\d{3,4}${KO_SEP}\\d{4}(?!\\d)`,
  "gu",
);
const REP_NUMBER_UNIT =
  "(?:kcal|cal|kj|칼로리|킬로칼로리|보|걸음|steps?|ml|mg|mcg|kg|g|iu|원|won|개|분|회|시간|초|일|cc|km|m|미터|%|퍼센트)";
/**
 * Korean representative numbers 15XX/16XX/18XX-XXXX (1588-1234, 1644 1234,
 * "TEL.1588-1234", "대표번호,1588-1234"), unless a unit or a range follows
 * ("1600-1800kcal", "1500-1600보", "1600-1800 kcal"). "." or "," blocks a match
 * only after a digit, so decimals and thousands ("3.1588-1234", "11,588-1234")
 * stay text.
 */
const REP_NUMBER_RE = new RegExp(
  `(?<![\\d+])(?<!\\d[.,])1[568]\\d{2}${KO_SEP}\\d{4}(?!\\d)(?![.,]\\d)(?!\\s*[-~]\\s*\\d)(?!${REP_NUMBER_UNIT})` +
    `(?!\\s+${REP_NUMBER_UNIT}(?![가-힣a-z]))`,
  "giu",
);
/** A round ascending pair ≤ 1000 apart ("1600-1800") reads as a calorie/step range, not a number. */
function repNumberReplacer(match: string): string {
  const digits = match.replace(/\D/gu, "");
  const from = Number(digits.slice(0, 4));
  const to = Number(digits.slice(4));
  return to > from && to - from <= 1000 && from % 100 === 0 && to % 100 === 0 ? match : TOKEN.phone;
}
const US_SEP = "[-.\\s]";
const US_PHONE_RE = new RegExp(
  `(?<![\\d+])(?:\\+?1${US_SEP}?)?(?:\\(\\d{3}\\)\\s?|\\d{3}${US_SEP})\\d{3}${US_SEP}\\d{4}(?!\\d)`,
  "gu",
);
/** Any other +CC number; kept only when it carries 8–15 digits. */
const INTL_PHONE_RE = /(?<![\w+])\+[1-9]\d{0,2}(?:[-.\s]?\(?\d{1,4}\)?){2,6}(?!\d)/gu;
const intlPhoneReplacer = (match: string) => {
  const digits = match.replace(/\D/g, "").length;
  return digits >= 8 && digits <= 15 ? TOKEN.phone : match;
};
/**
 * Contiguous 10–11-digit runs: Korean numbers starting with 0/1 (01012345678,
 * 0212345678, 15551234567) and US 10-digit numbers (5551234567). Shorter runs
 * (dates like 20261201, 7-digit "5551234") are kept on purpose: too ambiguous.
 */
/** ASCII word boundaries, so ids/hex tokens ("0123456789abcdef…") never count as phones. */
const CONTIGUOUS_PHONE_RE = /(?<![\w+])(?<!\d[.,])(?:[01]\d{9,10}|[2-9]\d{9})(?!\w)(?![.,]\d)/gu;

/* 6. Addresses ------------------------------------------------------ */

/**
 * What may follow a Korean building/lot number: end, a non-word char, or a
 * particle/address word. A counter or unit ("30분", "2포", "10km") — directly
 * attached or after a space — means it is not an address ("산책길 30분").
 */
const KO_NUMBER_FOLLOWER = "(?:에서|에|은|는|이|가|을|를|으로|까지|부터|쪽|앞|근처|층|호|번지|빌딩|건물)";
const KO_UNIT_WORD =
  "(?:분|시간|시|초|번|회|개월|개|포|봉|알|정|잔|컵|일|주|달|년|월|도|명|살|세|키로|킬로|걸음|바퀴|차|박|배|kg|g|mg|ml|km|m|cm|%|times?|mins?|minutes?|hours?|hrs?|days?)";
const KO_AFTER_NUMBER = `(?![.,]\\d)(?=$|[^\\d가-힣A-Za-z]|${KO_NUMBER_FOLLOWER})(?!\\s*${KO_UNIT_WORD}(?![가-힣A-Za-z]))`;

/** Common adverbs/compounds that end in 로/길 but are not road names. */
const ROAD_STOP = new Set([
  "새로", "따로", "서로", "별로", "주로", "바로", "대로", "그대로", "마음대로", "맘대로", "제대로", "멋대로",
  "제멋대로", "때로", "실제로", "정말로", "진짜로", "절대로", "스스로", "저절로", "억지로", "위로", "뒤로",
  "홀로", "날로", "산책길", "출근길", "퇴근길", "가는길", "오는길", "지름길", "귀갓길", "등굣길", "하굣길",
  "골목길", "밤길", "빗길", "눈길",
]);
const KO_ROAD_RE = new RegExp(
  `(?<![가-힣0-9])([가-힣][가-힣0-9]*?(?<!으)(?:로|길))(?:\\s?\\d{1,4}번?(?:길|가))?\\s?\\d{1,5}(?:-\\d{1,5})?${KO_AFTER_NUMBER}`,
  "gu",
);
const roadReplacer = (match: string, road: string) => (ROAD_STOP.has(road) ? match : TOKEN.address);

const KO_LOT_RE = /(?<![가-힣0-9])[가-힣][가-힣0-9]*?(?:동|리|가)\s?(?:산\s?)?\d{1,5}(?:-\d{1,5})?\s?번지/gu;

/**
 * Activity words that are never neighborhoods: compounds ending in 운동/활동/행동
 * (근력운동, 신체활동, 배변활동, 이상행동) and heart-rate terms. A district word
 * in front does not make them an address ("강남구 운동 1-2" stays text).
 */
const NEVER_DONG_RE = /^(?:[가-힣]*(?:운동|활동|행동)|심박동|심장박동)$/u;
/**
 * Words ending in 동 that are usually not neighborhoods ("운동 1-2", "이동 중"):
 * the families above plus compounds ending in 이동 (suffix match), and other
 * words matched whole, so real dongs such as 대연동 or 효자동 are not stopped by
 * a suffix. These ambiguous ones (이동, 연동, 파동, …) are real dong names too,
 * so a district word in front overrides them for lot addresses.
 */
const DONG_STOP_RE =
  /^(?:[가-힣]*(?:운동|활동|행동|이동)|노동|감동|충동|진동|변동|태동|연동|자동|공동|작동|출동|소동|난동|파동|박동|심박동|심장박동|맥동|유동|거동|기동|율동|요동|약동|아동|혼동|선동|발동|가동|구동|부동|동동)$/u;
/**
 * Lot address with a hyphenated number, optionally led by its 구/시/군
 * ("분당구 정자동 178-1", "성수동2가 123-4"). A district word right before the
 * 동 word overrides DONG_STOP_RE ("수지구 이동 12-3", "제주시 연동 312-1"), but
 * never NEVER_DONG_RE ("강남구 운동 1-2", "신체활동 2-3" stay text).
 */
const KO_DONG_LOT_RE = new RegExp(
  `(?<![가-힣0-9])(([가-힣]{1,4}?(?:구|시|군))\\s+)?([가-힣][가-힣0-9]*?동(?:\\d{1,2}가)?)\\s?\\d{1,5}-\\d{1,5}${KO_AFTER_NUMBER}`,
  "gu",
);
function dongLotReplacer(match: string, districtPart: string | undefined, district: string | undefined, dong: string): string {
  if (NEVER_DONG_RE.test(dong)) return match;
  if (district !== undefined && !REGION_STOP_RE.test(district)) return TOKEN.address;
  if (DONG_STOP_RE.test(dong)) return match;
  return (districtPart ?? "") + TOKEN.address;
}

const KO_APT_RE = /(?<!\d)\d{1,4}\s?동\s?\d{1,5}\s?호/gu;

/**
 * Words ending in 시/군/구 that are not districts ("서울 친구", "서울 다시"),
 * matched whole, except the 친구 family, matched as a suffix (남자친구, 여자친구).
 */
const REGION_STOP_RE =
  /^(?:[가-힣]*친구|남친|여친|식구|가구|도구|연구|요구|입구|출구|기구|야구|축구|농구|배구|탁구|족구|장구|창구|완구|문구|공구|전구|지구|안구|혈구|백혈구|적혈구|림프구|호중구|단핵구|다시|역시|혹시|잠시|당시|동시|즉시|항시|임시|일시|정시|몇시|한시|두시|세시|네시|감시|무시|표시|지시|제시|개시|도시|수시|평시|상시|아군|국군|해군|공군|육군|장군)$/u;
const KO_REGION_L1 =
  "(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주|충청북|충청남|전라북|전라남|경상북|경상남)(?:특별자치시|특별자치도|특별시|광역시|시|도)?";
const KO_REGION_RE = new RegExp(
  `(?<![가-힣])${KO_REGION_L1}((?:\\s+[가-힣]{1,4}?(?:시|군|구)){1,2})(\\s+([가-힣][가-힣0-9]{0,4}?동))?`,
  "gu",
);
/** Without a lot number, an activity word after the district stays text ("서울시 강남구 운동"). */
function regionReplacer(match: string, levels: string, dongPart: string | undefined, dong: string | undefined): string {
  if (levels.trim().split(/\s+/u).some((level) => REGION_STOP_RE.test(level))) return match;
  return dong !== undefined && DONG_STOP_RE.test(dong) ? TOKEN.address + dongPart : TOKEN.address;
}

const KO_GU_DONG_RE = /(?<![가-힣])([가-힣]{1,4}?구)\s+([가-힣][가-힣0-9]{0,4}?동)/gu;
const guDongReplacer = (match: string, gu: string, dong: string) =>
  REGION_STOP_RE.test(gu) || DONG_STOP_RE.test(dong) ? match : TOKEN.address;

/** Region/district/neighborhood words that belong to a following [address]. */
const KO_ADDRESS_PREFIX_WORD_RE = new RegExp(`^(?:${KO_REGION_L1}|[가-힣][가-힣0-9]{0,5}(?:시|군|구|동))$`, "u");
const isAddressPrefixWord = (word: string) =>
  KO_ADDRESS_PREFIX_WORD_RE.test(word) && !REGION_STOP_RE.test(word) && !DONG_STOP_RE.test(word);
const PREFIX_SEPARATOR_CHAR = /[\s,]/u;
const PREFIX_WORD_CHAR = /[가-힣0-9]/u;

/**
 * Folds the run of region/district/neighborhood words directly before each
 * [address] into it ("서울 강남구 [address]" → "[address]"). Walks backwards
 * word by word (linear time; a regex would need one fixed-point pass per word).
 */
function absorbAddressPrefixes(text: string): string {
  const parts = text.split(TOKEN.address);
  for (let i = 0; i < parts.length - 1; i++) {
    const head = parts[i];
    let keep = head.length;
    for (;;) {
      let end = keep;
      while (end > 0 && PREFIX_SEPARATOR_CHAR.test(head[end - 1])) end--;
      let start = end;
      while (start > 0 && PREFIX_WORD_CHAR.test(head[start - 1])) start--;
      if (!isAddressPrefixWord(head.slice(start, end))) break;
      keep = start;
    }
    parts[i] = head.slice(0, keep);
  }
  return parts.join(TOKEN.address);
}

/** "Dr" is Drive only when no capitalized word or [person] follows: "2 Advil Dr. Kim" is a title. */
const US_STREET_SUFFIX =
  `(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr(?!\\.?\\s+(?:${TOKEN.person}|(?!(?:Apt|Apartment|Suite|Ste|Unit)\\b)[A-Z]))|Lane|Ln|Court|Ct|Way|Place|Pl)`;
const US_STREET_RE = new RegExp(
  `(?<![\\w-])\\d{1,6}\\s+(?:(?:[A-Z][A-Za-z'-]*|\\d+(?:st|nd|rd|th))\\.?\\s+){1,4}${US_STREET_SUFFIX}\\b\\.?` +
    `(?:\\s+(?:N|S|E|W|NE|NW|SE|SW)\\b\\.?)?(?:,?\\s*(?:Apt|Apartment|Suite|Ste|Unit|#)\\.?\\s*#?\\s*[A-Za-z0-9-]+)?`,
  "gu",
);
const US_CITY_RE = new RegExp(
  `(?<![A-Za-z])[A-Z][a-z]+(?:\\s[A-Z][a-z]+){0,2},\\s?(?:${US_STATES})\\s\\d{5}(?:-\\d{4})?(?!\\d)`,
  "gu",
);

/* 7. Facility names ------------------------------------------------- */

const KO_FACILITY_SUFFIX = "(?:한방병원|여성의원|산부인과|한의원|클리닉|병원|의원|약국)";
const KO_FACILITY_RE = new RegExp(`(?<![가-힣A-Za-z0-9])([가-힣A-Za-z0-9]+?)${KO_FACILITY_SUFFIX}`, "gu");

/**
 * Generic modifiers: a facility word whose name part is made ONLY of these is
 * a generic word, not a name ("한의원" = 한+의원, "대학병원", "동네약국",
 * "피부클리닉", "국회의원"). Stripped repeatedly from the end of the name part.
 */
const KO_GENERIC_FACILITY_WORDS = [
  "한", "한방", "여성", "여성전문", "대학", "대학교", "종합", "동네", "우리동네", "개인", "큰", "작은", "요양", "재활",
  "전문", "상급", "협력", "지역", "아동", "어린이", "소아", "동물", "치과", "내과", "외과", "소아과", "소아청소년과",
  "산부인과", "부인과", "피부과", "안과", "이비인후과", "정형외과", "신경과", "신경외과", "정신과",
  "정신건강의학과", "가정의학과", "비뇨기과", "비뇨의학과", "성형외과", "흉부외과", "재활의학과", "통증의학과",
  "마취통증의학과", "영상의학과", "내분비내과", "난임", "근처", "옆", "앞", "집앞", "다른", "새", "같은", "그", "이",
  "저", "우리", "해당", "본", "대형", "중소", "공공", "국립", "시립", "도립", "공립", "사립", "국군", "보건", "응급",
  "야간", "일반", "전용", "지정", "거점", "부인", "피부", "비만", "다이어트", "탈모", "통증", "척추", "관절", "수면",
  "체형", "교정", "국회", "시", "구", "도", "군", "단골", "유명한", "좋은", "가까운", "어느", "무슨", "아무",
  "모든", "여러", "다니던", "다니는", "갔던", "가던",
];
const KO_GENERIC_FACILITY_TAIL = new RegExp(
  `(?:${[...KO_GENERIC_FACILITY_WORDS].sort((a, b) => b.length - a.length).join("|")}|\\d+차|\\d+시간?)$`,
  "u",
);

function isGenericKoFacility(name: string): boolean {
  let rest = name;
  while (KO_GENERIC_FACILITY_TAIL.test(rest)) rest = rest.replace(KO_GENERIC_FACILITY_TAIL, "");
  return rest === "";
}
const koFacilityReplacer = (match: string, name: string) => (isGenericKoFacility(name) ? match : TOKEN.clinic);

const EN_FACILITY_RE =
  /(?<![A-Za-z])((?:[A-Z][A-Za-z0-9'&./-]*\s+){1,5})(?:Women's Clinic|Medical Center|Clinic|Hospital)(?![A-Za-z])/gu;
/** Leading words that are sentence context, kept in the output ("The [clinic]"). */
const EN_LEAD_WORDS = new Set([
  "The", "A", "An", "My", "Our", "Your", "His", "Her", "Their", "This", "That", "Same", "New", "Old", "Another",
  "Next", "Last", "Nearby", "Big", "Small", "Today", "Yesterday", "Tomorrow", "Tonight", "Morning", "Afternoon",
  "Evening", "Went", "Visited", "Called", "Booked", "Saw", "At", "To", "From", "In", "Back",
]);
/** Name words that only describe a kind of facility ("University Hospital", "Dental Clinic"). */
const EN_GENERIC_WORDS = new Set([
  "University", "General", "Community", "Children's", "Childrens", "Women's", "Womens", "Fertility", "Dental",
  "Animal", "Veterinary", "Vet", "Medical", "Walk-in", "Urgent", "Care", "Korean", "Oriental", "Herbal",
  "Medicine", "Acupuncture", "OB/GYN", "OBGYN", "OB-GYN", "Specialty", "Private", "Public", "Regional", "County",
  "Family", "Primary", "Teaching", "Mental", "Health", "Sleep", "Pain", "Skin", "Wellness", "IVF", "Local",
]);
function enFacilityReplacer(match: string, nameWords: string): string {
  const words = nameWords.trim().split(/\s+/u);
  let lead = 0;
  while (lead < words.length && EN_LEAD_WORDS.has(words[lead])) lead++;
  const name = words.slice(lead);
  if (name.every((w) => EN_GENERIC_WORDS.has(w))) return match;
  return [...words.slice(0, lead), TOKEN.clinic].join(" ");
}

/* 8. Person names --------------------------------------------------- */

const KO_SURNAMES_TWO = ["남궁", "황보", "제갈", "선우", "독고", "사공"];
/**
 * Common one-syllable surnames. Deliberately omitted (rare as surnames, frequent
 * as ordinary words before a title): 부(부원장), 수(수간호사), 간, 시, 복, 매, 피,
 * 사, 상, 제(제 선생님 = "my"), 여(여선생님), 모(모 선생님 = "a certain"), 예, 어, 명.
 */
const KO_SURNAMES_ONE =
  "김이박최정강조윤장임한오서신권황안송류유전홍고문양손배백허남심노하곽성차주우구민진나지엄채원천방공현함변염추도소석선설마길연위표기반라왕금옥육인맹탁국은편용경봉";
const KO_SURNAME_ALT = `${KO_SURNAMES_TWO.join("|")}|[${KO_SURNAMES_ONE}]`;
/** Role titles allow a surname alone ("김원장님", "김쌤이", "박 쌤"). */
const KO_ROLE_TITLES = ["간호사님", "간호사", "원장님", "원장", "선생님", "선생", "교수님", "교수", "실장님", "실장", "쌤", "샘"];
const KO_HONORIFICS = ["씨", "님"];
/** 쌤통 (serves you right), 샘물/샘플/샘나 (spring water, sample, jealous) are not titles. */
const KO_TITLE_GUARD: Record<string, string> = { 쌤: "(?!통)", 샘: "(?![물플나솟터])" };
const KO_TITLE_ALT = [...KO_ROLE_TITLES, ...KO_HONORIFICS].map((t) => t + (KO_TITLE_GUARD[t] ?? "")).join("|");
const KO_PERSON_RE = new RegExp(`(?<![가-힣])(${KO_SURNAME_ALT})([가-힣]{0,2}?)( ?)(${KO_TITLE_ALT})`, "gu");

/** Whole words (surname+given, or with the title root) that are not names. */
const KO_NOT_NAME_WORDS = new Set(["한의원", "한의대", "도우미", "금요일", "지난주", "이번주", "정교수", "조교수"]);
/**
 * Last syllables that mark a particle/adjective/profession/casual verb ending,
 * not a given name ("오후에 원장님", "유명한 선생님", "한의사 선생님",
 * "전문의 선생님", "정신과 선생님", "의사 추천함"). Common name endings
 * (은, 이, 가, 서, 나) are NOT listed; see KO_NOT_NAME_PREFIXES.
 */
const KO_GIVEN_LAST_BLOCK = new Set([
  ..."는을를에엔께때의과와랑로도만한운던된할사대장번실달적들터려데면고며게님함됨옴음줌짐심봄",
]);
/**
 * Leading two syllables of common words (time words, family, clinic terms) that
 * are not names. Prefixes of popular full names (이건우, 이제훈, 정도윤, 한주원)
 * are deliberately absent.
 */
const KO_NOT_NAME_PREFIXES = new Set([
  "오늘", "오전", "오후", "오랜", "이번", "이전", "이후", "이거", "이게", "이분", "이틀", "이따", "이야", "이름",
  "지난", "지금", "지시", "주말", "주사", "나중", "하루", "하나", "우리", "한번", "한약", "한방", "한의", "한참",
  "한달", "한마", "정말", "진짜", "진료", "진맥", "진찰", "진단", "원래", "전화",
  "전에", "전부", "남편", "남친", "남자", "엄마", "오빠", "고모", "고민", "이모", "신랑", "방문", "문진", "조금",
  "차라", "금방", "금요", "마침", "성함", "기분", "기억", "소개", "소견", "권장", "권고",
]);

/**
 * One-syllable surname → surname alone (role titles only) or + 2-syllable given
 * name; two-syllable surname → + 0–2 syllables (honorifics need ≥ 1).
 */
function hasKoNameShape(surname: string, given: string, isRole: boolean): boolean {
  const g = given.length;
  return surname.length === 2 ? isRole || g > 0 : g === 2 || (isRole && g === 0);
}

function isNotAKoName(surname: string, given: string, titleRoot: string): boolean {
  const word = surname + given;
  return (
    KO_NOT_NAME_WORDS.has(word) ||
    KO_NOT_NAME_WORDS.has(word + titleRoot) ||
    KO_GIVEN_LAST_BLOCK.has(given.slice(-1)) ||
    KO_NOT_NAME_PREFIXES.has(word.slice(0, 2))
  );
}

function koPersonReplacer(match: string, surname: string, given: string, space: string, title: string): string {
  const isRole = !KO_HONORIFICS.includes(title);
  return hasKoNameShape(surname, given, isRole) && !isNotAKoName(surname, given, title.replace(/님$/u, ""))
    ? TOKEN.person + space + title
    : match;
}

/**
 * Titles written BEFORE a surname-led name: "한의사 김지영", "원장 김지영이",
 * "닥터 김". The name must end at a word boundary or a particle, and "의사 한 명"
 * (a count) is not "Doctor Han". Without a space after the title, a bare
 * surname is not enough ("원장이", "의사도", "원장은" are title + particle), so
 * at least one given-name syllable is required.
 */
const KO_PREFIX_TITLES = "한의사|부원장|대표원장|원장|닥터|의사";
const KO_NAME_FOLLOWER = "(?:께서|에게|한테|이랑|이|가|은|는|을|를|의|도|만|께|랑|과|와|님|씨)";
const KO_COUNTER = "(?:명|분|번|가지|개월|달|주|시간)";
const KO_PREFIXED_PERSON_RE = new RegExp(
  `(?<![가-힣])(${KO_PREFIX_TITLES})( ?)(${KO_SURNAME_ALT})([가-힣]{0,2}?)` +
    `(?=(${KO_NAME_FOLLOWER})|$|[^가-힣\\s]|\\s(?!${KO_COUNTER}))`,
  "gu",
);
/** A surname alone plus a particle can spell an ordinary word ("의사 정도면" = 정도). */
const KO_SURNAME_PARTICLE_WORDS = new Set(["정도", "진도", "한도", "강도", "고도", "주도", "조도", "정의", "한가"]);
function koPrefixedPersonReplacer(
  match: string,
  title: string,
  space: string,
  surname: string,
  given: string,
  follower: string | undefined,
): string {
  const particleWord = given === "" && KO_SURNAME_PARTICLE_WORDS.has(surname + (follower ?? ""));
  const separated = space !== "" || given !== "";
  return separated && hasKoNameShape(surname, given, true) && !isNotAKoName(surname, given, "") && !particleWord
    ? title + space + TOKEN.person
    : match;
}

/** Romanized Korean surnames before a Korean title (Konglish: "Kim 원장님", "Jiyoung Park 선생님"). */
const ROMAN_SURNAMES =
  "Kim|Lee|Yi|Park|Choi|Jung|Jeong|Chung|Kang|Cho|Jo|Yoon|Yun|Jang|Chang|Lim|Im|Han|Oh|Seo|Suh|Shin|Kwon|Hwang|Ahn|Song|Yoo|Yu|Ryu|Hong|Jeon|Jun|Ko|Moon|Yang|Son|Sohn|Bae|Baek|Heo|Nam|Shim|Noh|Roh|Ha|Kwak|Sung|Cha|Joo|Woo|Koo|Min|Jin|Na|Ji|Chae|Won|Chun|Bang|Kong|Hyun|Byun|Yeo|Seok|Namgoong|Hwangbo|Jegal|Sunwoo|Dokgo";
const ROMAN_SURNAME_SET = new Set(ROMAN_SURNAMES.split("|").map((s) => s.toLowerCase()));
const ROMAN_KO_PERSON_RE = new RegExp(
  `(?<![A-Za-z])(?:[A-Z][a-z]+[ -])?(?:${ROMAN_SURNAMES})(?:[ -][A-Z][a-z]+(?:-[a-z]+)?)?(?![A-Za-z])( ?)(${KO_TITLE_ALT})`,
  "gu",
);

/**
 * English titles, case-insensitive ("Dr. Kim", "dr kim", "DR. KIM"); the title
 * is kept ("Dr. [person]") and up to three name tokens are replaced
 * ("Dr. Kim Ji Young" → "Dr. [person]").
 * - First name word: capitalized, or a romanized Korean surname, so "MS diagnosis"
 *   and "dr said" stay text. After ALL-CAPS DR/MR/MS without a period it must be
 *   ALL CAPS or a romanized surname: "MS Contin", "MR Angiography" stay text.
 * - A Hangul word after a title must be surname-led and pass the Korean name
 *   checks ("dr 말로는", "doctor 정말" stay text); a bare surname needs a
 *   capitalized title ("Dr. 김"); one trailing particle is kept ("Dr. [person]이").
 * - Further tokens are consumed only while capitalized and not common words.
 * One apostrophe after the first letter is part of a name (O'Brien); a
 * possessive 's is not ("Ms. [person]'s clinic").
 */
const EN_TITLES = "dr|mr|mrs|ms|mx|prof|professor|doctor";
const EN_NAME_WORD = "[a-z](?:'(?!s\\b))?[a-z]+(?:-[a-z]+)*";
const EN_PERSON_RE = new RegExp(
  `(?<![a-z])(${EN_TITLES})(\\.?\\s+)(${EN_NAME_WORD}|[가-힣]{1,4})((?:[ \\t]+(?!(?:${EN_TITLES})\\b)${EN_NAME_WORD}){0,2})`,
  "giu",
);
/** Words (and medical terms) that follow a title but are not names. */
const EN_NOT_NAME_WORDS = new Set([
  "said", "says", "told", "tells", "recommended", "recommends", "prescribed", "prescribes", "gave", "gives", "wants",
  "wanted", "thinks", "thought", "was", "is", "will", "would", "could", "should", "and", "or", "the", "a", "an",
  "appointment", "appt", "visit", "visited", "office", "today", "tomorrow", "yesterday", "at", "in", "on", "to",
  "for", "with", "about", "also", "again", "just", "only", "then", "now", "if", "but", "so", "as", "asked", "asks",
  "suggested", "suggests", "called", "calls", "did", "does", "has", "had", "have", "ordered", "orders", "checked",
  "checks", "saw", "sees", "noted", "mentioned", "explained", "here", "there", "this", "that", "my", "your", "our",
  "his", "her", "their", "clinic", "hospital", "please", "thanks", "mri", "ct", "pet", "ecg", "ekg", "contin",
  "angiography", "angiogram", "scan", "test", "tests", "result", "results",
]);
const EN_CAPS_ABBREV_TITLE = /^(?:DR|MR|MS)$/u;
const KO_TRAILING_PARTICLE = new Set([..."이가은는을를의도만께랑과와"]);

function isEnFirstName(word: string, capsAbbrevTitle: boolean): boolean {
  const lower = word.toLowerCase();
  if (EN_NOT_NAME_WORDS.has(lower)) return false;
  return ROMAN_SURNAME_SET.has(lower) || (capsAbbrevTitle ? word === word.toUpperCase() : /^[A-Z]/u.test(word));
}
const isEnRestName = (word: string) => /^[A-Z]/u.test(word) && !EN_NOT_NAME_WORDS.has(word.toLowerCase());

/** A Hangul word after an English title: surname-led, name-shaped, not a common word. */
function isKoNameAfterTitle(word: string, capitalizedTitle: boolean): boolean {
  const two = KO_SURNAMES_TWO.find((s) => word.startsWith(s));
  const surname = two ?? word.slice(0, 1);
  if (two === undefined && !KO_SURNAMES_ONE.includes(surname)) return false;
  const given = word.slice(surname.length);
  return (given !== "" || capitalizedTitle) && hasKoNameShape(surname, given, true) && !isNotAKoName(surname, given, "");
}

function enPersonReplacer(match: string, title: string, sep: string, first: string, rest: string): string {
  let nameEnd: number;
  if (/^[가-힣]/u.test(first)) {
    const capitalized = /^[A-Z]/u.test(title);
    if (isKoNameAfterTitle(first, capitalized)) nameEnd = first.length;
    else if (KO_TRAILING_PARTICLE.has(first.slice(-1)) && isKoNameAfterTitle(first.slice(0, -1), capitalized)) {
      nameEnd = first.length - 1;
    } else nameEnd = 0;
  } else {
    const capsAbbrev = EN_CAPS_ABBREV_TITLE.test(title) && !sep.startsWith(".");
    nameEnd = isEnFirstName(first, capsAbbrev) ? first.length : 0;
  }
  if (nameEnd === 0) return match;
  const tokens = rest.match(/[ \t]+\S+/gu) ?? [];
  let consumed = 0;
  while (consumed < tokens.length && isEnRestName(tokens[consumed].trim())) consumed++;
  return title + sep + TOKEN.person + first.slice(nameEnd) + tokens.slice(consumed).join("");
}

/* ------------------------------------------------------------------ */
/* Ordered pipeline                                                    */
/* ------------------------------------------------------------------ */

const RULES: readonly Rule[] = [
  // 1. links
  regexRule("link", URL_RE, linkReplacer),
  regexRule("link", BARE_DOMAIN_RE, linkReplacer),
  // 2. emails
  regexRule("email", EMAIL_RE, TOKEN.email),
  // 3. known names (longest first, case-insensitive, separator-tolerant)
  { category: "known_clinic", apply: (s, c) => (c.clinic ? s.replace(c.clinic, TOKEN.clinic) : s) },
  { category: "known_person", apply: (s, c) => (c.person ? s.replace(c.person, TOKEN.person) : s) },
  // 4. ids
  regexRule("uuid", UUID_RE, TOKEN.id),
  regexRule("uuid", HEX32_RE, TOKEN.id),
  regexRule("rrn", RRN_RE, TOKEN.id),
  // 5. phones
  regexRule("phone", PLUS82_RE, TOKEN.phone),
  regexRule("phone", KO_MOBILE_RE, TOKEN.phone),
  regexRule("phone", KO_MOBILE_ALT_SEP_RE, TOKEN.phone),
  regexRule("phone", KO_LANDLINE_RE, TOKEN.phone),
  regexRule("phone", REP_NUMBER_RE, repNumberReplacer),
  regexRule("phone", US_PHONE_RE, TOKEN.phone),
  regexRule("phone", INTL_PHONE_RE, intlPhoneReplacer),
  regexRule("phone", CONTIGUOUS_PHONE_RE, TOKEN.phone),
  // 6. addresses
  //    most specific first, so region words are folded in afterwards
  regexRule("address", KO_LOT_RE, TOKEN.address),
  regexRule("address", KO_DONG_LOT_RE, dongLotReplacer),
  regexRule("address", KO_APT_RE, TOKEN.address),
  regexRule("address", KO_ROAD_RE, roadReplacer),
  regexRule("address", KO_REGION_RE, regionReplacer),
  regexRule("address", KO_GU_DONG_RE, guDongReplacer),
  regexRule("address", US_STREET_RE, TOKEN.address),
  regexRule("address", US_CITY_RE, TOKEN.address),
  { category: null, apply: absorbAddressPrefixes },
  // 7. facility names (heuristic; scrub only)
  regexRule(null, KO_FACILITY_RE, koFacilityReplacer),
  regexRule(null, EN_FACILITY_RE, enFacilityReplacer),
  // 8. titled person names (heuristic; scrub only)
  regexRule(null, KO_PERSON_RE, koPersonReplacer),
  regexRule(null, KO_PREFIXED_PERSON_RE, koPrefixedPersonReplacer),
  regexRule(null, ROMAN_KO_PERSON_RE, `${TOKEN.person}$1$2`),
  regexRule(null, EN_PERSON_RE, enPersonReplacer),
];

const DETECT_RULES = RULES.filter((r): r is Rule & { category: PiiCategory } => r.category !== null);
/** Every single-regex rule, scrub-only heuristics included. */
const RULE_PATTERNS: readonly RegExp[] = RULES.flatMap((r) => (r.re ? [r.re] : []));
const ADJACENT_ADDRESSES = new RegExp(`${TOKEN.address}(?:[\\s,]*${TOKEN.address})+`, "gu");

/** One pass over masked text (placeholders are TOKEN characters). */
function scrubOnce(masked: string, ctx: CompiledContext): string {
  let out = masked;
  for (const rule of RULES) out = rule.apply(out, ctx);
  return out.replace(ADJACENT_ADDRESSES, TOKEN.address);
}

function scrubCompiled(text: string, ctx: CompiledContext): string {
  // Every changing pass replaces non-token text (or merges tokens), so this
  // reaches a fixed point; the result is therefore idempotent.
  let out = mask(normalizeText(text));
  let prev: string;
  do {
    prev = out;
    out = scrubOnce(prev, ctx);
  } while (out !== prev);
  return unmask(out);
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

function uniqueNames(values: ReadonlyArray<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = (value ?? "").trim();
    const key = nameKey(trimmed).toLowerCase();
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/** Builds a ScrubContext from the user's regimens (non-empty trimmed clinicName values, deduped). */
export function buildScrubContext(
  regimens: ReadonlyArray<Pick<Regimen, "clinicName">>,
  extra?: ScrubContext,
): ScrubContext {
  return {
    clinicNames: uniqueNames([...regimens.map((r) => r.clinicName), ...(extra?.clinicNames ?? [])]),
    personNames: uniqueNames(extra?.personNames ?? []),
  };
}

/** Redacts PII from free text. Deterministic and idempotent. Pass `{}` when no names apply. */
export function scrubText(text: string, ctx: ScrubContext): SanitizedText {
  return asSanitized(scrubCompiled(text, compileContext(ctx)));
}

const collapseWhitespace = (text: string) => text.replace(/\s+/gu, " ").trim();

/** Start of a `re` match that spans `cut`, or `cut` when none does. */
function startOfMatchAcross(text: string, cut: number, re: RegExp): number {
  for (const m of text.matchAll(re)) {
    if (m.index >= cut) break;
    if (m.index + m[0].length > cut) return m.index;
  }
  return cut;
}

/**
 * Caps RAW (normalized, collapsed) note text at `max` UTF-16 units, before any
 * scrubbing, so a cut can never turn scrubbed text into a new PII-shaped tail.
 * The cut never splits a surrogate pair, never ends inside a word, and never
 * ends inside anything a scrub rule or a ctx name matches in the full text
 * ("…010 1234" of "010 1234 5678", "가상 테스트" of "가상 테스트 한의원"): such a
 * fragment could be partial PII that no rule recognizes, so it is dropped whole.
 */
function capRawNote(text: string, max: number, ctx: CompiledContext): string {
  if (text.length <= max) return text;
  let cut = max;
  const last = text.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  if (text[cut] !== " ") {
    const space = text.lastIndexOf(" ", cut);
    if (space !== -1) cut = space;
  }
  const patterns = [...RULE_PATTERNS, ...[ctx.clinic, ctx.person].filter((re): re is RegExp => re !== null)];
  let moved = true;
  while (moved) {
    moved = false;
    for (const re of patterns) {
      const start = startOfMatchAcross(text, cut, re);
      if (start < cut) {
        cut = start;
        moved = true;
      }
    }
  }
  return text.slice(0, cut).trimEnd();
}

/**
 * collapse → cap the RAW text → scrub → collapse. Placeholders can be longer
 * than what they replace ("Dr. Li" → "Dr. [person]"), so the raw cap shrinks
 * until the scrubbed note fits RAW_NOTE_MAX_CHARS; the result is therefore a
 * fixed point and sanitizeNote is idempotent. Scrubbed text is never cut.
 */
function sanitizeNoteCompiled(rawNote: string, ctx: CompiledContext): string {
  const collapsed = collapseWhitespace(normalizeText(rawNote));
  let limit = RAW_NOTE_MAX_CHARS;
  let out = collapseWhitespace(scrubCompiled(capRawNote(collapsed, limit, ctx), ctx));
  while (out.length > RAW_NOTE_MAX_CHARS) {
    // Shrink proportionally to the expansion, always by at least one unit.
    limit = Math.min(limit - 1, Math.floor((limit * RAW_NOTE_MAX_CHARS) / out.length));
    out = collapseWhitespace(scrubCompiled(capRawNote(collapsed, limit, ctx), ctx));
  }
  return out;
}

/** Alias with note-specific trimming: collapse runs of whitespace, trim, cap at RAW_NOTE_MAX_CHARS. */
export function sanitizeNote(rawNote: string, ctx: ScrubContext): SanitizedText {
  return asSanitized(sanitizeNoteCompiled(rawNote, compileContext(ctx)));
}

export const SNIPPET_ELLIPSIS = "…";
/** Placeholder spans in scrubbed text ("[clinic]", "[phone]", …); a snippet cut never lands inside one. */
const PLACEHOLDER_SPAN_RE = new RegExp(MASK_RE.source, "gu");

/**
 * Cut index for a snippet of at most `limit` UTF-16 units: the last space at
 * or before `limit` when it keeps at least half of the budget (whole words);
 * otherwise `limit` itself, moved back so it never splits a surrogate pair or
 * a placeholder. Either way the caller re-scrubs the cut text.
 */
function snippetCut(text: string, limit: number): number {
  const space = text.lastIndexOf(" ", limit);
  if (space > 0 && space >= limit / 2) return space;
  let cut = limit;
  const last = text.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  for (const m of text.matchAll(PLACEHOLDER_SPAN_RE)) {
    if (m.index < cut && m.index + m[0].length > cut) cut = m.index;
  }
  return cut;
}

/**
 * sanitizeNote, then (if longer than `maxChars`) cut on a safe boundary with a
 * trailing "…", then scrubbed again: a prefix can form a PII shape the full
 * text did not have ("1588-1234 ~ 1600" → "1588-1234…"). A re-scrub can make
 * the text longer ("ab.kr…" → "[link]…"), so the cut shrinks until it fits.
 * Deterministic; the result is at most `maxChars` units and passes findPii.
 */
export function sanitizeNoteSnippet(rawNote: string, ctx: ScrubContext, maxChars: number): SanitizedText {
  if (!Number.isInteger(maxChars) || maxChars < 1) {
    throw new RangeError("sanitizeNoteSnippet: maxChars must be a positive integer");
  }
  const c = compileContext(ctx);
  const full = sanitizeNoteCompiled(rawNote, c);
  if (full.length <= maxChars) return asSanitized(full);
  let limit = maxChars - SNIPPET_ELLIPSIS.length;
  for (;;) {
    const cut = snippetCut(full, limit);
    const out = collapseWhitespace(scrubCompiled(full.slice(0, cut).trimEnd() + SNIPPET_ELLIPSIS, c));
    if (out.length <= maxChars) return asSanitized(out);
    limit = cut - 1;
  }
}

/**
 * Start index for a tail of at most `limit` units: `length − limit` when that
 * is already a word start; else just after the next space when the tail keeps
 * at least half of the budget (whole words); otherwise `length − limit` itself,
 * moved forward so it never starts on the low half of a surrogate pair or
 * inside a placeholder.
 */
function tailCut(text: string, limit: number): number {
  const from = text.length - limit;
  if (text[from - 1] === " ") return from;
  const space = text.indexOf(" ", from);
  if (space !== -1 && space + 1 <= from + limit / 2) return space + 1;
  let start = from;
  const first = text.charCodeAt(start);
  if (first >= 0xdc00 && first <= 0xdfff) start += 1;
  for (const m of text.matchAll(PLACEHOLDER_SPAN_RE)) {
    if (m.index < start && m.index + m[0].length > start) start = m.index + m[0].length;
  }
  return start;
}

function sanitizeNoteTailCompiled(rawNote: string, c: CompiledContext, maxChars: number): string {
  // Scrub the whole note first, so a cut can never hide a trigger ("Dr." | "Kim").
  const full = collapseWhitespace(scrubCompiled(collapseWhitespace(normalizeText(rawNote)), c));
  if (full.length <= maxChars) return full;
  let limit = maxChars - SNIPPET_ELLIPSIS.length;
  for (;;) {
    const start = tailCut(full, limit);
    const out = collapseWhitespace(scrubCompiled(SNIPPET_ELLIPSIS + full.slice(start).trimStart(), c));
    if (out.length <= maxChars) return out;
    limit = full.length - start - 1;
  }
}

/**
 * The NEWEST part of a note: the whole note is scrubbed first; if it is
 * longer than `maxChars`, the tail is kept from a safe boundary with a leading
 * "…" and scrubbed again (a cut can form a new PII shape, and a re-scrub can
 * grow the text, so the cut shrinks until it fits). Deterministic; the result
 * is at most `maxChars` units and passes findPii.
 */
export function sanitizeNoteTail(rawNote: string, ctx: ScrubContext, maxChars: number): SanitizedText {
  if (!Number.isInteger(maxChars) || maxChars < 1) {
    throw new RangeError("sanitizeNoteTail: maxChars must be a positive integer");
  }
  return asSanitized(sanitizeNoteTailCompiled(rawNote, compileContext(ctx), maxChars));
}

/** Deep copy with object keys in code-point order. Null-prototype objects keep a "__proto__" key as data. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  const out = Object.create(null) as Record<string, unknown>;
  const source = value as Record<string, unknown>;
  for (const key of Object.keys(source).sort()) out[key] = sortKeys(source[key]);
  return out;
}

/**
 * Canonical JSON: JSON round-trip (drops undefined / functions, applies
 * toJSON, turns -0 into 0, non-finite numbers into null), then object keys
 * sorted at every depth. Array order is kept. Same data → same string,
 * whatever the key insertion order. Throws TypeError for values JSON cannot
 * represent (top-level undefined, cycles, BigInt).
 */
export function canonicalJson(value: unknown): string {
  const text = JSON.stringify(value);
  if (text === undefined) throw new TypeError("canonicalJson: value is not JSON-serializable");
  return JSON.stringify(sortKeys(JSON.parse(text)));
}

/** Payloads built here → the ScrubContext they were checked with (runtime half of the brand). */
const PAYLOAD_CONTEXTS = new WeakMap<object, ScrubContext>();

/**
 * The only way to build a provider payload: canonical JSON of `value`, checked
 * by assertNoPii (with `ctx`) on exactly what will be sent. The result is
 * frozen. Throws PiiLeakError (categories only) or TypeError (not
 * JSON-serializable).
 */
export function toSanitizedLlmPayload(value: unknown, ctx: ScrubContext): SanitizedLlmPayload {
  const json = canonicalJson(value);
  assertNoPii(JSON.parse(json), ctx);
  const payload = Object.freeze({ json });
  PAYLOAD_CONTEXTS.set(payload, {
    clinicNames: [...(ctx.clinicNames ?? [])],
    personNames: [...(ctx.personNames ?? [])],
  });
  return payload as unknown as SanitizedLlmPayload;
}

/**
 * Re-runs assertNoPii on exactly `payload.json` with the ScrubContext it was
 * built with (lib/ai/provider.ts calls this right before every provider call).
 * A look-alike object that toSanitizedLlmPayload did not build (e.g. a cast) is
 * rejected with PiiLeakError(["unverified_payload"]).
 */
export function assertSanitizedPayload(payload: SanitizedLlmPayload): void {
  const ctx = PAYLOAD_CONTEXTS.get(payload);
  if (ctx === undefined) throw new PiiLeakError(["unverified_payload"]);
  assertNoPii(JSON.parse(payload.json), ctx);
}

function summarizeRegimen(regimen: RegimenSummary, ctx: CompiledContext): RegimenSummary {
  return {
    type: regimen.type,
    label: scrubCompiled(regimen.label, ctx),
    focusTags: regimen.focusTags.map((tag) => scrubCompiled(tag, ctx)),
    startedAt: regimen.startedAt,
    endedAt: regimen.endedAt,
    isBaselinePillStop: regimen.isBaselinePillStop,
  };
}

/**
 * Regimen → RegimenSummary: drops id, clinicName, notes, createdAt; scrubs label
 * and every focusTags entry. The regimen's own clinicName is always added to the
 * scrub context, so it is redacted from its label even with an empty ctx.
 */
export function toLlmRegimenSummary(regimen: Regimen, ctx: ScrubContext): RegimenSummary {
  return summarizeRegimen(regimen, compileContext(buildScrubContext([regimen], ctx)));
}

/**
 * Deep copy of WindowStats with free text scrubbed (activeRegimens[].label/focusTags,
 * regimenChanges[].regimen.label/focusTags, supplementDays[].name). Every object is
 * rebuilt from its schema keys, so unknown keys (e.g., a stray clinicName) are dropped.
 * Numbers/dates/enums are copied unchanged.
 */
export function sanitizeWindowStats(stats: WindowStats, ctx: ScrubContext): WindowStats {
  const c = compileContext(ctx);
  const t = stats.constitutionalTrends;
  type Half = WindowStats["constitutionalTrends"]["firstHalf"];
  const half = (h: Half): Half => ({
    dateFrom: h.dateFrom,
    dateTo: h.dateTo,
    totalDays: h.totalDays,
    daysLogged: h.daysLogged,
    coldHandsFeet: h.coldHandsFeet,
    lowerAbdomenCold: h.lowerAbdomenCold,
    digestionGood: h.digestionGood,
    sleepGood: h.sleepGood,
    bloating: h.bloating,
    pelvicTwinge: h.pelvicTwinge,
  });
  return {
    dateFrom: stats.dateFrom,
    dateTo: stats.dateTo,
    totalDaysInWindow: stats.totalDaysInWindow,
    daysLogged: stats.daysLogged,
    daysWithoutNaturalBleed: stats.daysWithoutNaturalBleed,
    anchorType: stats.anchorType,
    anchorDate: stats.anchorDate,
    guardrailLevel: stats.guardrailLevel,
    countSuppressedReason: stats.countSuppressedReason,
    pillStopDate: stats.pillStopDate,
    hanYakAdherence: {
      daysWithAnyDose: stats.hanYakAdherence.daysWithAnyDose,
      daysWithFullTwoDoses: stats.hanYakAdherence.daysWithFullTwoDoses,
      totalPouchesLogged: stats.hanYakAdherence.totalPouchesLogged,
    },
    energyDistribution: {
      low: stats.energyDistribution.low,
      steady: stats.energyDistribution.steady,
      good: stats.energyDistribution.good,
    },
    cycleEvents: stats.cycleEvents.map((e) => ({ date: e.date, signal: e.signal })),
    constitutionalTrends: {
      firstHalf: half(t.firstHalf),
      secondHalf: half(t.secondHalf),
      delta: {
        coldHandsFeet: t.delta.coldHandsFeet,
        lowerAbdomenCold: t.delta.lowerAbdomenCold,
        digestionGood: t.delta.digestionGood,
        sleepGood: t.delta.sleepGood,
        bloating: t.delta.bloating,
        pelvicTwinge: t.delta.pelvicTwinge,
      },
      rateDelta: {
        coldHandsFeet: t.rateDelta.coldHandsFeet,
        lowerAbdomenCold: t.rateDelta.lowerAbdomenCold,
        digestionGood: t.rateDelta.digestionGood,
        sleepGood: t.rateDelta.sleepGood,
        bloating: t.rateDelta.bloating,
        pelvicTwinge: t.rateDelta.pelvicTwinge,
      },
    },
    supplementDays: stats.supplementDays.map((s) => ({ name: scrubCompiled(s.name, c), days: s.days })),
    activeRegimens: stats.activeRegimens.map((r) => summarizeRegimen(r, c)),
    regimenChanges: stats.regimenChanges.map((change) => ({
      date: change.date,
      kind: change.kind,
      regimen: summarizeRegimen(change.regimen, c),
    })),
  };
}

const BOOLEAN_SIGNAL_KEYS = [
  "cold_hands_feet",
  "lower_abdomen_cold",
  "bloating",
  "pelvic_twinge",
  "acne_flare",
] as const;

function sanitizeBodySignals(signals: BodySignals, ctx: CompiledContext): BodySignals {
  const out: BodySignals = {};
  for (const key of BOOLEAN_SIGNAL_KEYS) {
    const value = signals[key];
    if (value !== undefined) out[key] = value;
  }
  if (signals.digestion !== undefined) out.digestion = signals.digestion;
  if (signals.sleep !== undefined) out.sleep = signals.sleep;
  if (signals.mood !== undefined) out.mood = scrubCompiled(signals.mood, ctx);
  return out;
}

/** LLM-safe "today so far" (SPEC §5.1). null → null. */
export function sanitizeDayContext(log: DailyLog | null, ctx: ScrubContext): LlmDayContext | null {
  if (!log) return null;
  const c = compileContext(ctx);
  return {
    hanYakDoses: log.hanYakDoses,
    cycleSignal: log.cycleSignal,
    energyLevel: log.energyLevel,
    bodySignals: sanitizeBodySignals(log.bodySignals, c),
    supplementsTaken: log.supplementsTaken.map((s) => asSanitized(scrubCompiled(s, c))),
    // The stored note grows by appends: keep its newest part (SPEC §5.1 "today so far").
    priorNote: asSanitized(sanitizeNoteTailCompiled(log.rawNote ?? "", c, RAW_NOTE_MAX_CHARS)) || null,
  };
}

const FORBIDDEN_KEY_LOOKUP = new Map<string, string>(FORBIDDEN_PAYLOAD_KEYS.map((k) => [k.toLowerCase(), k]));

function detectInString(text: string, ctx: CompiledContext, found: Set<string>): void {
  const masked = mask(normalizeText(text));
  for (const rule of DETECT_RULES) {
    if (!found.has(rule.category) && rule.apply(masked, ctx) !== masked) found.add(rule.category);
  }
}

/** What JSON.stringify would actually send, or undefined when it throws (cycles, BigInt) or yields nothing. */
function serializedForm(payload: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(payload)) as unknown;
  } catch {
    // Not serializable as a whole: the original-graph walk still covers it.
    return undefined;
  }
}

/**
 * Deep-walks a payload and returns sorted, unique category codes, never values:
 * PiiCategory | "forbidden_key:<keyName>" (keys matched case-insensitively,
 * reported by canonical name). Heuristic facility/person rules are scrub-only.
 *
 * Both what would actually be sent (JSON.parse(JSON.stringify(payload)), so a
 * toJSON() that emits PII is caught) and the original object graph are walked,
 * and the categories are unioned. Map and Set serialize to {} and so never reach
 * the LLM verbatim, but their entries are still scanned in the original-graph
 * walk (privacy-first: a later serializer may expand them). Strings, numbers,
 * bigints, object keys, array items and Map keys/values are scanned; cycles are
 * visited once.
 */
export function findPii(payload: unknown, ctx: ScrubContext): string[] {
  const c = compileContext(ctx);
  const found = new Set<string>();
  const seen = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") return detectInString(value, c, found);
    if (typeof value === "number" || typeof value === "bigint") return detectInString(String(value), c, found);
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value) || value instanceof Set) {
      for (const item of value) visit(item);
      return;
    }
    if (value instanceof Map) {
      for (const [key, child] of value) {
        visit(key);
        visit(child);
      }
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      const forbidden = FORBIDDEN_KEY_LOOKUP.get(key.toLowerCase());
      if (forbidden) found.add(`forbidden_key:${forbidden}`);
      detectInString(key, c, found);
      visit(child);
    }
  };
  visit(serializedForm(payload));
  visit(payload);
  return [...found].sort();
}

/** Throws PiiLeakError (message lists categories only) if findPii returns anything. */
export function assertNoPii(payload: unknown, ctx: ScrubContext): void {
  const categories = findPii(payload, ctx);
  if (categories.length > 0) throw new PiiLeakError(categories);
}
