/**
 * PII scrubber for every LLM payload (SPEC §4.3, AGENTS.md "LLM rules").
 *
 * Pure and deterministic: no env, clock, network, or randomness.
 *
 * Pipeline (scrubText):
 *  0. Normalize: strip Unicode format chars (\p{Cf}: zero-width space/joiner,
 *     BOM, bidi controls, soft hyphen), NFC (recomposes decomposed Hangul), map
 *     full-width ASCII / small-form variants / math alphanumerics to ASCII
 *     (targeted NFKC), and turn every space separator (\p{Zs}) into " ".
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

/** Keys that must never appear anywhere in an LLM payload. */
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
  supplementsTaken: string[];
  /** rawNote via sanitizeNote; null if empty. */
  priorNote: string | null;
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
const SPACE_SEPARATORS = /\p{Zs}/gu;

function normalizeText(text: string): string {
  return text
    .replace(FORMAT_CHARS, "")
    .replace(RESERVED_CHARS, "")
    .normalize("NFC")
    .replace(COMPAT_FORMS, (c) => c.normalize("NFKC"))
    .replace(SPACE_SEPARATORS, " ");
}

/* ------------------------------------------------------------------ */
/* Placeholder protection                                              */
/* ------------------------------------------------------------------ */

type PlaceholderKind = keyof typeof PLACEHOLDERS;
const PLACEHOLDER_KINDS = Object.keys(PLACEHOLDERS) as PlaceholderKind[];
const PLACEHOLDER_VALUES: readonly string[] = Object.values(PLACEHOLDERS);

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
 * Names shorter than this (after removing whitespace) are ignored: a one-letter
 * "name" would erase ordinary text (e.g., "한" inside every "한약").
 */
const MIN_KNOWN_NAME_CHARS = 2;
const ASCII_ALNUM = /^[A-Za-z0-9]$/;

/** Whitespace-free comparison key shared by dedupe and pattern building. */
const nameKey = (name: string) => normalizeText(name).replace(/\s+/gu, "");

function compileNames(names: readonly string[] | undefined): RegExp | null {
  const patterns = new Map<string, number>();
  for (const name of names ?? []) {
    const chars = Array.from(nameKey(name));
    if (chars.length < MIN_KNOWN_NAME_CHARS) continue;
    // Whitespace-tolerant: "가상테스트한의원" also matches "가상 테스트 한의원".
    const body = chars.map(escapeRegExp).join("\\s*");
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

function compileContext(ctx: ScrubContext | undefined): CompiledContext {
  return { clinic: compileNames(ctx?.clinicNames), person: compileNames(ctx?.personNames) };
}

/* ------------------------------------------------------------------ */
/* Rule building blocks                                                */
/* ------------------------------------------------------------------ */

type Rule = {
  /** findPii category, or null for heuristic rules that only scrub. */
  category: PiiCategory | null;
  /** Runs on masked text (placeholders are TOKEN characters). */
  apply: (text: string, ctx: CompiledContext) => string;
};

type Replacer = (match: string, ...groups: string[]) => string;

const regexRule = (category: PiiCategory | null, re: RegExp, replacement: string | Replacer): Rule => ({
  category,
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
const DASHES = "\\u2010-\\u2015\\u2212";
/** Between Korean digit groups: optional whitespace around at most one - . or dash variant. */
const KO_SEP = `\\s*[-.${DASHES}]?\\s*`;
const PLUS82_RE = new RegExp(
  `(?<![\\w+])\\+82${KO_SEP}(?:\\(0\\)${KO_SEP})?0?(?:1[016789]|2|[3-6]\\d|70)${KO_SEP}\\d{3,4}${KO_SEP}\\d{4}(?!\\d)`,
  "gu",
);
/** A US "ST 02115-1234" ZIP+4 is not a Seoul landline. */
const NOT_AFTER_US_STATE = `(?<!,\\s?(?:${US_STATES})\\s)`;
const KO_MOBILE_RE = new RegExp(`(?<![\\d+])${NOT_AFTER_US_STATE}01[016789]${KO_SEP}\\d{3,4}${KO_SEP}\\d{4}(?!\\d)`, "gu");
const KO_LANDLINE_RE = new RegExp(
  `(?<![\\d+])${NOT_AFTER_US_STATE}0(?:2|[3-6]\\d|70)${KO_SEP}\\d{3,4}${KO_SEP}\\d{4}(?!\\d)`,
  "gu",
);
const US_SEP = `[-.\\s${DASHES}]`;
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

/** Activity/medical words ending in 동 that are not neighborhoods ("운동 1-2"). */
const DONG_STOP_RE =
  /(?:운동|활동|이동|행동|노동|감동|충동|진동|변동|태동|연동|자동|공동|작동|출동|소동|난동|파동|박동|맥동|유동|거동|기동|율동|요동|약동|아동|혼동|선동|발동|가동|구동|부동|동동)$/u;
const KO_DONG_LOT_RE = new RegExp(
  `(?<![가-힣0-9])([가-힣][가-힣0-9]*?동)\\s?\\d{1,5}-\\d{1,5}${KO_AFTER_NUMBER}`,
  "gu",
);
const dongLotReplacer = (match: string, dong: string) => (DONG_STOP_RE.test(dong) ? match : TOKEN.address);

const KO_APT_RE = /(?<!\d)\d{1,4}\s?동\s?\d{1,5}\s?호/gu;

/** Common words ending in 시/군/구 that are not districts ("서울 친구", "서울 다시"). */
const REGION_STOP_RE =
  /(?:친구|식구|가구|도구|연구|요구|입구|출구|기구|야구|축구|농구|배구|탁구|족구|장구|창구|완구|문구|공구|전구|지구|안구|혈구|림프구|호중구|다시|역시|혹시|잠시|당시|동시|즉시|항시|임시|일시|정시|몇시|한시|두시|세시|네시|감시|무시|표시|지시|제시|개시|도시|수시|평시|상시|아군|국군|해군|공군|육군|장군)$/u;
const KO_REGION_L1 =
  "(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주|충청북|충청남|전라북|전라남|경상북|경상남)(?:특별자치시|특별자치도|특별시|광역시|시|도)?";
const KO_REGION_RE = new RegExp(
  `(?<![가-힣])${KO_REGION_L1}((?:\\s+[가-힣]{1,4}?(?:시|군|구)){1,2})(\\s+([가-힣][가-힣0-9]{0,4}?동))?`,
  "gu",
);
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
  `(?<![\\w-])\\d{1,6}\\s+(?:(?:[A-Z][A-Za-z'’-]*|\\d+(?:st|nd|rd|th))\\.?\\s+){1,4}${US_STREET_SUFFIX}\\b\\.?` +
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
  /(?<![A-Za-z])((?:[A-Z][A-Za-z0-9'’&./-]*\s+){1,5})(?:Women['’]s Clinic|Medical Center|Clinic|Hospital)(?![A-Za-z])/gu;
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
const KO_ROLE_TITLES = ["간호사님", "간호사", "원장님", "원장", "선생님", "선생", "교수님", "교수", "실장님", "실장"];
const KO_HONORIFICS = ["씨", "님"];
const KO_TITLE_ALT = [...KO_ROLE_TITLES, ...KO_HONORIFICS].join("|");
const KO_PERSON_RE = new RegExp(
  `(?<![가-힣])(${KO_SURNAMES_TWO.join("|")}|[${KO_SURNAMES_ONE}])([가-힣]{0,2}?)( ?)(${KO_TITLE_ALT})`,
  "gu",
);

/** Whole words (surname+given, or with the title root) that are not names. */
const KO_NOT_NAME_WORDS = new Set(["한의원", "한의대", "도우미", "금요일", "지난주", "이번주", "정교수", "조교수"]);
/**
 * Last syllables that mark a particle/adjective/profession, not a given name
 * ("오후에 원장님", "유명한 선생님", "한의사 선생님", "전문의 선생님", "정신과 선생님").
 * Common name endings (은, 이, 가, 서, 나) are NOT listed; see KO_NOT_NAME_PREFIXES.
 */
const KO_GIVEN_LAST_BLOCK = new Set([
  ..."는을를에엔께때의과와랑로도만한운던된할사대장번실달적들터려데면고며게",
]);
/** Leading two syllables of common words (time words, family, clinic terms) that are not names. */
const KO_NOT_NAME_PREFIXES = new Set([
  "오늘", "오전", "오후", "오랜", "이번", "이전", "이제", "이후", "이거", "이건", "이게", "이분", "이틀", "이따",
  "지난", "지금", "주말", "주사", "나중", "하루", "하나", "우리", "한번", "한약", "한방", "한의", "한참", "한달",
  "한주", "정말", "정도", "진짜", "진료", "진맥", "진찰", "원래", "전화", "전에", "전부", "남편", "남친", "남자",
  "엄마", "오빠", "고모", "이모", "신랑", "방문", "문진", "조금", "차라", "금방", "금요", "마침", "성함", "기분",
  "기억", "소개",
]);

function koPersonReplacer(match: string, surname: string, given: string, space: string, title: string): string {
  const isRole = !KO_HONORIFICS.includes(title);
  const g = given.length;
  // Shape: one-syllable surname → surname alone (role titles only) or + 2-syllable
  // given name; two-syllable surname → + 0–2 syllables (honorifics need ≥ 1).
  const validShape = surname.length === 2 ? isRole || g > 0 : g === 2 || (isRole && g === 0);
  const word = surname + given;
  const notAName =
    KO_NOT_NAME_WORDS.has(word) ||
    KO_NOT_NAME_WORDS.has(word + title.replace(/님$/u, "")) ||
    KO_GIVEN_LAST_BLOCK.has(given.slice(-1)) ||
    KO_NOT_NAME_PREFIXES.has(word.slice(0, 2));
  return validShape && !notAName ? TOKEN.person + space + title : match;
}

/** Romanized Korean surnames before a Korean title (Konglish: "Kim 원장님", "Jiyoung Park 선생님"). */
const ROMAN_SURNAMES =
  "Kim|Lee|Yi|Park|Choi|Jung|Jeong|Chung|Kang|Cho|Jo|Yoon|Yun|Jang|Chang|Lim|Im|Han|Oh|Seo|Suh|Shin|Kwon|Hwang|Ahn|Song|Yoo|Yu|Ryu|Hong|Jeon|Jun|Ko|Moon|Yang|Son|Sohn|Bae|Baek|Heo|Nam|Shim|Noh|Roh|Ha|Kwak|Sung|Cha|Joo|Woo|Koo|Min|Jin|Na|Ji|Chae|Won|Chun|Bang|Kong|Hyun|Byun|Yeo|Seok|Namgoong|Hwangbo|Jegal|Sunwoo|Dokgo";
const ROMAN_KO_PERSON_RE = new RegExp(
  `(?<![A-Za-z])(?:[A-Z][a-z]+[ -])?(?:${ROMAN_SURNAMES})(?:[ -][A-Z][a-z]+(?:-[a-z]+)?)?(?![A-Za-z])( ?)(${KO_TITLE_ALT})`,
  "gu",
);

/** English titles keep the title: "Dr. Kim Jiyoung" → "Dr. [person]". */
const EN_PERSON_RE =
  /(?<![A-Za-z])(Dr|Mr|Mrs|Ms|Mx|Prof|Professor|Doctor)(\.?\s+)(?:[A-Z][A-Za-z]+(?:[-'’](?!s\b)[A-Za-z]+)*(?:[ \t]+[A-Z][A-Za-z]+(?:[-'’](?!s\b)[A-Za-z]+)*)?|[가-힣]{1,4})/gu;

/* ------------------------------------------------------------------ */
/* Ordered pipeline                                                    */
/* ------------------------------------------------------------------ */

const RULES: readonly Rule[] = [
  // 1. links
  regexRule("link", URL_RE, linkReplacer),
  regexRule("link", BARE_DOMAIN_RE, linkReplacer),
  // 2. emails
  regexRule("email", EMAIL_RE, TOKEN.email),
  // 3. known names (longest first, case-insensitive, whitespace-tolerant)
  { category: "known_clinic", apply: (s, c) => (c.clinic ? s.replace(c.clinic, TOKEN.clinic) : s) },
  { category: "known_person", apply: (s, c) => (c.person ? s.replace(c.person, TOKEN.person) : s) },
  // 4. ids
  regexRule("uuid", UUID_RE, TOKEN.id),
  regexRule("uuid", HEX32_RE, TOKEN.id),
  regexRule("rrn", RRN_RE, TOKEN.id),
  // 5. phones
  regexRule("phone", PLUS82_RE, TOKEN.phone),
  regexRule("phone", KO_MOBILE_RE, TOKEN.phone),
  regexRule("phone", KO_LANDLINE_RE, TOKEN.phone),
  regexRule("phone", US_PHONE_RE, TOKEN.phone),
  regexRule("phone", INTL_PHONE_RE, intlPhoneReplacer),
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
  regexRule(null, ROMAN_KO_PERSON_RE, `${TOKEN.person}$1$2`),
  regexRule(null, EN_PERSON_RE, `$1$2${TOKEN.person}`),
];

const DETECT_RULES = RULES.filter((r): r is Rule & { category: PiiCategory } => r.category !== null);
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

/** Redacts PII from free text. Deterministic and idempotent. */
export function scrubText(text: string, ctx?: ScrubContext): string {
  return scrubCompiled(text, compileContext(ctx));
}

/** Cuts to `max` UTF-16 units without splitting a surrogate pair or a placeholder. */
function capLength(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  const cut = last >= 0xd800 && last <= 0xdbff ? max - 1 : max;
  const open = text.lastIndexOf("[", cut - 1);
  const splitsPlaceholder =
    open !== -1 && PLACEHOLDER_VALUES.some((p) => text.startsWith(p, open) && open + p.length > cut);
  return text.slice(0, splitsPlaceholder ? open : cut).trimEnd();
}

function sanitizeNoteCompiled(rawNote: string, ctx: CompiledContext): string {
  const collapsed = rawNote.replace(/\s+/gu, " ").trim();
  return capLength(scrubCompiled(collapsed, ctx).replace(/\s+/gu, " ").trim(), RAW_NOTE_MAX_CHARS);
}

/** Alias with note-specific trimming: collapse runs of whitespace, trim, cap at RAW_NOTE_MAX_CHARS. */
export function sanitizeNote(rawNote: string, ctx?: ScrubContext): string {
  return sanitizeNoteCompiled(rawNote, compileContext(ctx));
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
 * scrub context, so it is redacted from its label even without a ctx.
 */
export function toLlmRegimenSummary(regimen: Regimen, ctx?: ScrubContext): RegimenSummary {
  return summarizeRegimen(regimen, compileContext(buildScrubContext([regimen], ctx)));
}

/**
 * Deep copy of WindowStats with free text scrubbed (activeRegimens[].label/focusTags,
 * regimenChanges[].regimen.label/focusTags, supplementDays[].name). Every object is
 * rebuilt from its schema keys, so unknown keys (e.g., a stray clinicName) are dropped.
 * Numbers/dates/enums are copied unchanged.
 */
export function sanitizeWindowStats(stats: WindowStats, ctx?: ScrubContext): WindowStats {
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
export function sanitizeDayContext(log: DailyLog | null, ctx?: ScrubContext): LlmDayContext | null {
  if (!log) return null;
  const c = compileContext(ctx);
  return {
    hanYakDoses: log.hanYakDoses,
    cycleSignal: log.cycleSignal,
    energyLevel: log.energyLevel,
    bodySignals: sanitizeBodySignals(log.bodySignals, c),
    supplementsTaken: log.supplementsTaken.map((s) => scrubCompiled(s, c)),
    priorNote: sanitizeNoteCompiled(log.rawNote ?? "", c) || null,
  };
}

const FORBIDDEN_KEY_LOOKUP = new Map<string, string>(FORBIDDEN_PAYLOAD_KEYS.map((k) => [k.toLowerCase(), k]));

function detectInString(text: string, ctx: CompiledContext, found: Set<string>): void {
  const masked = mask(normalizeText(text));
  for (const rule of DETECT_RULES) {
    if (!found.has(rule.category) && rule.apply(masked, ctx) !== masked) found.add(rule.category);
  }
}

/**
 * Deep-walks any JSON-like payload (strings, numbers, object keys and values,
 * arrays). Returns sorted, unique category codes, never values:
 * PiiCategory | "forbidden_key:<keyName>" (keys matched case-insensitively,
 * reported by canonical name). Heuristic facility/person rules are scrub-only.
 */
export function findPii(payload: unknown, ctx?: ScrubContext): string[] {
  const c = compileContext(ctx);
  const found = new Set<string>();
  const seen = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") return detectInString(value, c, found);
    if (typeof value === "number" || typeof value === "bigint") return detectInString(String(value), c, found);
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      const forbidden = FORBIDDEN_KEY_LOOKUP.get(key.toLowerCase());
      if (forbidden) found.add(`forbidden_key:${forbidden}`);
      detectInString(key, c, found);
      visit(child);
    }
  };
  visit(payload);
  return [...found].sort();
}

/** Throws PiiLeakError (message lists categories only) if findPii returns anything. */
export function assertNoPii(payload: unknown, ctx?: ScrubContext): void {
  const categories = findPii(payload, ctx);
  if (categories.length > 0) throw new PiiLeakError(categories);
}
