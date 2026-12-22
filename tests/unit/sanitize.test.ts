import { describe, expect, it } from "vitest";
import { buildScenario, SCENARIO_NAMES, SYNTHETIC_CLINIC_NAME, SYNTHETIC_PHONE } from "@/db/scenarios";
import {
  assertNoPii,
  assertSanitizedPayload,
  buildScrubContext,
  canonicalJson,
  findPii,
  FORBIDDEN_PAYLOAD_KEYS,
  PiiLeakError,
  PLACEHOLDERS,
  sanitizeDayContext,
  sanitizeNote,
  sanitizeNoteSnippet,
  sanitizeNoteTail,
  sanitizeWindowStats,
  scrubText,
  SNIPPET_ELLIPSIS,
  toLlmRegimenSummary,
  toSanitizedLlmPayload,
  type SanitizedLlmPayload,
  type SanitizedText,
  type ScrubContext,
} from "@/lib/ai/sanitize";
import {
  DailyLogSchema,
  RAW_NOTE_MAX_CHARS,
  RegimenSchema,
  RegimenSummarySchema,
  WindowStatsSchema,
  type DailyLog,
  type Regimen,
  type RegimenSummary,
  type WindowStats,
} from "@/lib/domain/types";

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

/** Explicit empty context: no stored clinic or person names apply. */
const NO_CTX: ScrubContext = {};
const CLINIC_CTX: ScrubContext = { clinicNames: [SYNTHETIC_CLINIC_NAME, "Seoul Women's Clinic"] };
const PERSON_CTX: ScrubContext = { personNames: ["Jane Roe", "Ann", "박지영"] };

/** [label, input, expected, ctx (defaults to NO_CTX)] */
type Case = [label: string, input: string, expected: string, ctx?: ScrubContext];

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/* ------------------------------------------------------------------ */
/* Positive table: every category, Korean / English / Konglish         */
/* ------------------------------------------------------------------ */

/** Bracketed Korean prefixes (Reviewer BLOCKER 1). */
const BRACKETED_KO_PHONES = [
  "(02) 555-1234",
  "(02)1234-5678",
  "02)555-1234",
  "(031) 1234-5678",
  "031)1234-5678",
  "(010) 9876-5432",
  "(010)-1234-5678",
  "Tel (02) 555-1234",
  "T. 02)555-1234",
];

/** Representative numbers right after "." or "," (Reviewer BLOCKER, re-review). */
const REP_AFTER_PUNCT: Array<[input: string, expected: string]> = [
  ["TEL.1588-1234", "TEL.[phone]"],
  ["T.1577-1234", "T.[phone]"],
  ["대표번호,1588-1234", "대표번호,[phone]"],
  ["02-555-1234,1588-1234", "[phone],[phone]"],
];

const POSITIVE: Record<string, Case[]> = {
  "clinic via ctx": [
    ["exact", "가상테스트한의원 다녀옴", "[clinic] 다녀옴", CLINIC_CTX],
    ["internal spaces", "가상 테스트 한의원에서 침 맞음", "[clinic]에서 침 맞음", CLINIC_CTX],
    ["partial spaces, Konglish", "가상테스트 한의원 visit was ok", "[clinic] visit was ok", CLINIC_CTX],
    ["English, case-insensitive", "went to SEOUL WOMEN'S CLINIC today", "went to [clinic] today", CLINIC_CTX],
    ["English, extra whitespace", "seoul  women's   clinic 예약함", "[clinic] 예약함", CLINIC_CTX],
    ["decomposed Hangul (NFD)", `${SYNTHETIC_CLINIC_NAME.normalize("NFD")} 감`, "[clinic] 감", CLINIC_CTX],
    ["bidi control inside", "가상\u202E테스트한의원", "[clinic]", CLINIC_CTX],
    ["hyphen separators", "가상-테스트-한의원", "[clinic]", CLINIC_CTX],
    ["space + middle dot", "가상 테스트·한의원", "[clinic]", CLINIC_CTX],
    ["underscore separators", "가상_테스트_한의원", "[clinic]", CLINIC_CTX],
    ["iOS smart apostrophe", "St. Mary’s Batch 1", "[clinic] Batch 1", { clinicNames: ["St. Mary's"] }],
  ],
  "generic clinic": [
    ["한의원 name", "푸른숲한의원 다녀옴", "[clinic] 다녀옴"],
    ["여성의원 name", "서울여성의원 예약", "[clinic] 예약"],
    ["branch word kept", "강남 차병원 다녀옴", "강남 [clinic] 다녀옴"],
    ["한방병원 name", "서울한방병원", "[clinic]"],
    ["산부인과 name", "미래산부인과 초음파", "[clinic] 초음파"],
    ["클리닉 name", "하늘클리닉", "[clinic]"],
    ["department inside name", "서울내과의원", "[clinic]"],
    ["pharmacy, Konglish", "온누리약국에서 vitamin 삼", "[clinic]에서 vitamin 삼"],
    ["ASCII brand + 병원", "CHA병원 검진 done", "[clinic] 검진 done"],
    ["English Clinic", "Went to Mayo Clinic today", "Went to [clinic] today"],
    ["English Hospital, lead word kept", "The Seoul National University Hospital ER", "The [clinic] ER"],
    ["Women's Clinic", "Sunrise Women's Clinic", "[clinic]"],
  ],
  person: [
    ["surname + 원장님", "김원장님이 맥 짚어줌", "[person]원장님이 맥 짚어줌"],
    ["surname, space, 원장님, Konglish", "김 원장님 said rest", "[person] 원장님 said rest"],
    ["full name + 선생님", "박지영 선생님이 설명해줌", "[person] 선생님이 설명해줌"],
    ["full name + 씨", "이수진씨 연락옴", "[person]씨 연락옴"],
    ["surname + 교수님", "최교수님 진료", "[person]교수님 진료"],
    ["surname + 간호사님", "박간호사님", "[person]간호사님"],
    ["surname + 실장님", "정실장님", "[person]실장님"],
    ["surname + 쌤", "김쌤이 말함", "[person]쌤이 말함"],
    ["surname, space, 쌤", "박 쌤", "[person] 쌤"],
    ["surname + 샘", "최샘 추천", "[person]샘 추천"],
    ["two-syllable surname 남궁", "남궁민 선생님", "[person] 선생님"],
    ["two-syllable surname alone", "황보 원장님", "[person] 원장님"],
    ["two-syllable surname + 씨", "선우진씨", "[person]씨"],
    ["한의사 before name", "한의사 김지영", "한의사 [person]"],
    ["원장 before name + particle", "원장 김지영이 맥 봄", "원장 [person]이 맥 봄"],
    ["원장 before name", "원장 김지영", "원장 [person]"],
    ["닥터 before surname", "닥터 김", "닥터 [person]"],
    ["의사 before name", "의사 박지영 말씀", "의사 [person] 말씀"],
    ["English Dr.", "Dr. Kim said rest", "Dr. [person] said rest"],
    ["English Mrs.", "Mrs. Lee called", "Mrs. [person] called"],
    ["English possessive kept", "Ms. Kim's clinic", "Ms. [person]'s clinic"],
    ["English lowercase title", "dr kim says rest", "dr [person] says rest"],
    ["English all caps", "DR. KIM", "DR. [person]"],
    ["English all caps, verb kept", "DR. KIM SAID REST", "DR. [person] SAID REST"],
    ["apostrophe surname", "Dr. O'Brien", "Dr. [person]"],
    ["smart-apostrophe surname", "Dr. O’Brien", "Dr. [person]"],
    ["second title not swallowed", "Mr. And Mrs. Kim", "Mr. And Mrs. [person]"],
    ["three romanized name tokens", "Dr. Kim Ji Young said rest", "Dr. [person] said rest"],
    ["three romanized name tokens at the end", "Dr. Kim Ji Young", "Dr. [person]"],
    ["Professor + full name", "Professor Lee Min Ho", "Professor [person]"],
    ["ALL-CAPS title, no period, ALL-CAPS name", "DR KIM 상담", "DR [person] 상담"],
    ["ALL-CAPS title, no period, romanized surname", "MR Kim called", "MR [person] called"],
    ["Dr. + full Hangul name", "Dr. 김지은 추천", "Dr. [person] 추천"],
    ["Dr. + Hangul name + particle", "Dr. 김이 말함", "Dr. [person]이 말함"],
    ["lowercase title + full Hangul name", "dr 김지영 말로는", "dr [person] 말로는"],
    ["Dr. + two-syllable surname", "Dr. 남궁민", "Dr. [person]"],
    ["title glued to a full name", "원장김지영", "원장[person]"],
    ["Dr. + Hangul name", "Dr. 김 추천", "Dr. [person] 추천"],
    ["romanized surname + 원장님", "Kim 원장님 said ok", "[person] 원장님 said ok"],
    ["romanized full name + 선생님", "Jiyoung Park 선생님", "[person] 선생님"],
    ["Dr. is a title, not Drive", "took 2 Advil Dr. Kim said rest", "took 2 Advil Dr. [person] said rest"],
    ["ctx person, English", "Jane Roe called", "[person] called", PERSON_CTX],
    ["ctx person, spacing/case", "jane  roe called", "[person] called", PERSON_CTX],
    ["ctx person, ASCII boundary", "Ann called", "[person] called", PERSON_CTX],
    ["ctx person, Hangul + particle", "박지영이랑 통화", "[person]이랑 통화", PERSON_CTX],
  ],
  phone: [
    ["KR mobile dashes", "010-1234-5678", "[phone]"],
    ["KR mobile dots", "010.1234.5678", "[phone]"],
    ["KR mobile spaces", "010 1234 5678", "[phone]"],
    ["KR mobile bare", "01012345678", "[phone]"],
    ["KR mobile spaced dashes", "call me at 010 - 1234 - 5678", "call me at [phone]"],
    ["KR mobile attached to Hangul", "연락처010-1234-5678로 문자", "연락처[phone]로 문자"],
    ["Seoul landline", "02-123-4567", "[phone]"],
    ["regional landline", "031-123-4567", "[phone]"],
    ["Seoul 10-digit run", "0212345678", "[phone]"],
    ["070", "070-1234-5678", "[phone]"],
    ["080 toll-free", "080-1234-5678", "[phone]"],
    ["0504 safe number", "0504-1234-5678", "[phone]"],
    ["050x spaced", "0505 123 4567", "[phone]"],
    ...BRACKETED_KO_PHONES.map((v): Case => [`bracketed prefix ${v}`, v, v.replace(/[(0-9][^a-zA-Z]*$/u, "[phone]")]),
    ["+82 space", "+82 10-1234-5678", "[phone]"],
    ["+82 dash", "+82-10-1234-5678", "[phone]"],
    ["+82 bare", "+821012345678", "[phone]"],
    ["+82 (0)2", "+82 (0)2 123 4567", "[phone]"],
    ["+82 (10)", "+82 (10) 1234-5678", "[phone]"],
    ["+82 (0)10", "+82 (0)10-1234-5678", "[phone]"],
    ["82 without plus", "82-10-1234-5678", "[phone]"],
    ["representative 1588", "1588-1234", "[phone]"],
    ["representative 1644 spaced", "1644 1234", "[phone]"],
    ["representative contiguous", "15771234", "[phone]"],
    ["representative 1800 + particle", "1800-1234로 전화", "[phone]로 전화"],
    ...REP_AFTER_PUNCT.map(([v, expected]): Case => [`representative after punctuation ${v}`, v, expected]),
    ["10-digit run after a label dot", "TEL.01012345678", "TEL.[phone]"],
    ["spaced parentheses (landline)", "( 02 ) 555-1234", "[phone]"],
    ["spaced parentheses (mobile)", "( 010 ) 1234-5678", "[phone]"],
    ["square brackets", "[02] 555-1234", "[phone]"],
    ["lenticular brackets", "【02】555-1234", "[phone]"],
    ["Hangul ㅡ as a dash", "010ㅡ1234ㅡ5678", "[phone]"],
    ["mobile with slashes", "010/1234/5678", "[phone]"],
    ["mobile with underscores", "010_1234_5678", "[phone]"],
    ["mobile with tildes", "010~1234~5678", "[phone]"],
    ["US parens", "(555) 123-4567", "[phone]"],
    ["US +1 spaces", "+1 555 123 4567", "[phone]"],
    ["US dots", "555.123.4567", "[phone]"],
    ["US 10-digit run", "5551234567", "[phone]"],
    ["US 11-digit run", "15551234567", "[phone]"],
    ["international", "+44 20 7946 0958 called", "[phone] called"],
    ["seed fake phone", SYNTHETIC_PHONE, "[phone]"],
  ],
  email: [
    ["plain", "jane.doe@example.com", "[email]"],
    ["Korean sentence", "메일 jane@x.co.kr 로 보내줌", "메일 [email] 로 보내줌"],
    ["uppercase", "JANE.DOE@EXAMPLE.COM", "[email]"],
    ["plus tag, trailing dot", "contact: first+tag@sub.example.org.", "contact: [email]."],
    ["local part looks like a domain", "john.me@example.com", "[email]"],
    ["attached to Hangul", "오늘jane_doe99@naver.com 확인", "오늘[email] 확인"],
  ],
  "address KR": [
    ["road + number", "테헤란로 123", "[address]"],
    ["road + hyphen number + particle", "봉은사로 12-3에 있음", "[address]에 있음"],
    ["road + 길 + number", "역삼로 10길 5", "[address]"],
    ["full address with apt", "서울시 강남구 테헤란로 123, 101동 1203호", "[address]"],
    ["lot 번지", "역삼동 123-4번지", "[address]"],
    ["lot without 번지", "역삼동 123-4", "[address]"],
    ["lot 동N가", "성수동2가 123-4", "[address]"],
    ["district + dong lot", "분당구 정자동 178-1", "[address]"],
    ["district overrides stop word 연동", "제주시 연동 312-1", "[address]"],
    ["district overrides stop word 이동", "수지구 이동 12-3", "[address]"],
    ["dong ending in a stop word (whole-word match)", "대연동 12-3", "[address]"],
    ["dong ending in 자동 (whole-word match)", "효자동 1-2", "[address]"],
    ["stopped district word kept", "친구 역삼동 1-2", "친구 [address]"],
    ["친구 family not folded into a road", "남자친구 테헤란로 123", "남자친구 [address]"],
    ["apartment unit", "101동 1203호", "[address]"],
    ["region pair", "서울시 강남구 살아요", "[address] 살아요"],
    ["three-level region", "경기도 성남시 분당구", "[address]"],
    ["region + dong", "서울 강남구 역삼동", "[address]"],
    ["gu + dong + particle", "강남구 역삼동에서 진료", "[address]에서 진료"],
    ["special city + lot", "서울특별시 강남구 역삼동 123-4번지", "[address]"],
    ["province + city + stop-word dong lot", "제주특별자치도 제주시 연동 312-1", "[address]"],
    ["numbered road", "주소: 서울 강남구 세종대로23길 5", "주소: [address]"],
    ["region kept apart from activity word", "서울시 강남구 운동", "[address] 운동"],
  ],
  "address US": [
    ["street", "123 Main St", "[address]"],
    ["street + apt", "456 Oak Avenue Apt 5B", "[address]"],
    ["Drive with period", "lives at 12 Elm Dr.", "lives at [address]"],
    ["ordinal street + #", "99 W 5th St #4", "[address]"],
    ["city, state zip", "San Francisco, CA 94103", "[address]"],
    ["zip+4 is not a Seoul landline", "Boston, MA 02115-1234", "[address]"],
    ["full line merged", "1600 Pennsylvania Ave NW, Washington, DC 20500", "[address]"],
    ["Konglish full line", "집 주소 123 Main St, Boston, MA 02115", "집 주소 [address]"],
  ],
  uuid: [
    ["v4", "123e4567-e89b-12d3-a456-426614174000", "[id]"],
    ["default user id", "user 00000000-0000-0000-0000-000000000001 note", "user [id] note"],
    ["uppercase", "ID: 123E4567-E89B-12D3-A456-426614174000", "ID: [id]"],
    ["Korean sentence", "레코드 a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d 확인", "레코드 [id] 확인"],
    ["hyphenless 32 hex", "0123456789abcdef0123456789abcdef", "[id]"],
  ],
  rrn: [
    ["with hyphen", "900101-1234567", "[id]"],
    ["bare, Korean", "주민번호 9001012234567", "주민번호 [id]"],
    ["with space", "RRN 850315 2345678", "RRN [id]"],
    ["foreigner gender digit", "외국인 900101-5234567", "외국인 [id]"],
  ],
  link: [
    ["https with query", "https://example.com/booking?id=3", "[link]"],
    ["www, trailing period kept", "see www.naver.com.", "see [link]."],
    ["bare short link, Korean", "naver.me/abc 예약", "[link] 예약"],
    ["parenthesized", "(https://x.kr/a).", "([link])."],
    ["uppercase scheme", "HTTP://EXAMPLE.ORG/A", "[link]"],
    ["URL containing a phone", "예약 링크 https://booking.clinic.kr/u/010-1234-5678 확인", "예약 링크 [link] 확인"],
  ],
};

const ALL_POSITIVE: Case[] = Object.values(POSITIVE).flat();

describe("PLACEHOLDERS", () => {
  it("exposes the exact placeholder strings", () => {
    expect(PLACEHOLDERS).toEqual({
      clinic: "[clinic]",
      person: "[person]",
      phone: "[phone]",
      email: "[email]",
      address: "[address]",
      id: "[id]",
      link: "[link]",
    });
  });
});

describe("scrubText — positive table", () => {
  for (const [category, cases] of Object.entries(POSITIVE)) {
    it(`has at least 4 ${category} cases`, () => {
      expect(cases.length).toBeGreaterThanOrEqual(4);
    });
    it.each(cases)(`${category}: %s`, (_label, input, expected, ctx) => {
      expect(scrubText(input, ctx ?? NO_CTX)).toBe(expected);
    });
  }

  it("keeps health content around the PII", () => {
    expect(scrubText("가상테스트한의원 김원장님이 맥 짚어줌, 아랫배 찌릿 010-1234-5678", CLINIC_CTX)).toBe(
      "[clinic] [person]원장님이 맥 짚어줌, 아랫배 찌릿 [phone]",
    );
  });

  it("redacts a representative number next to a clinic name", () => {
    expect(scrubText("차병원 대표번호 1577-1234 로 예약", NO_CTX)).toBe("[clinic] 대표번호 [phone] 로 예약");
    expect(findPii("1644-1234", NO_CTX)).toEqual(["phone"]);
  });
});

describe("scrubText — idempotence", () => {
  it.each(ALL_POSITIVE)("%s", (_label, input, _expected, ctx) => {
    const once = scrubText(input, ctx ?? NO_CTX);
    expect(scrubText(once, ctx ?? NO_CTX)).toBe(once);
  });

  it.each([
    ["[clinic] 원장님", "[clinic] 원장님"],
    ["[person]씨", "[person]씨"],
    ["Dr. [person] 123 Main Dr", "Dr. [person] [address]"],
    ["[address] 근처", "[address] 근처"],
    ["user typed [Clinic] literal", "user typed [Clinic] literal"],
  ])("never re-matches existing placeholders: %s", (input, expected) => {
    expect(scrubText(input, NO_CTX)).toBe(expected);
    expect(scrubText(expected, NO_CTX)).toBe(expected);
  });

  it("does not re-match a placeholder even when a ctx name equals its text", () => {
    const ctx = { clinicNames: ["clinic"] };
    const once = scrubText("[clinic] and clinic", ctx);
    expect(once).toBe("[clinic] and [clinic]");
    expect(scrubText(once, ctx)).toBe(once);
  });

  it("drops characters from the internal reserved range", () => {
    expect(scrubText("\uE000 x \uE00F", NO_CTX)).toBe(" x ");
  });
});

/* ------------------------------------------------------------------ */
/* Bracketed Korean prefixes through every entry point (BLOCKER 1)     */
/* ------------------------------------------------------------------ */

describe("bracketed Korean phone prefixes", () => {
  it.each(BRACKETED_KO_PHONES)("%s is redacted everywhere", (phone) => {
    const digits = phone.replace(/\D/gu, "");
    const noDigits = (text: string) => expect(text.replace(/\D/gu, "")).not.toContain(digits.slice(-4));

    expect(findPii(phone, NO_CTX)).toEqual(["phone"]);
    expect(findPii({ deep: [phone] }, NO_CTX)).toEqual(["phone"]);

    const note = sanitizeNote(`연락처 ${phone} 로 예약`, NO_CTX);
    expect(note).toContain("[phone]");
    noDigits(note);

    const day = sanitizeDayContext({ ...LOG, bodySignals: { mood: `불안 ${phone}` }, rawNote: `call ${phone}` }, NO_CTX);
    expect(day?.bodySignals.mood).toContain("[phone]");
    expect(day?.priorNote).toContain("[phone]");
    noDigits(JSON.stringify(day));

    const summary = toLlmRegimenSummary({ ...REGIMEN, focusTags: [`문의 ${phone}`] }, NO_CTX);
    expect(summary.focusTags[0]).toContain("[phone]");
    noDigits(summary.focusTags[0]);
  });
});

/* ------------------------------------------------------------------ */
/* Negative table: health text must survive unchanged                  */
/* ------------------------------------------------------------------ */

/** Every mapping-hint phrase and scope word from SPEC §5.1. */
const SPEC_MAPPING_HINTS = [
  "아침 한약만 먹음",
  "한약 두 번 다 먹음",
  "오늘 한약 못 먹음",
  "저녁 한약도 먹음",
  "took evening pouch too",
  "took 1 pouch",
  "피곤함",
  "exhausted",
  "괜찮음",
  "컨디션 좋음",
  "아랫배 찌릿",
  "pelvic twinge",
  "손발 차가움",
  "수족냉증",
  "아랫배 차가움",
  "속 편함",
  "더부룩",
  "소화 안됨",
  "부정출혈",
  "소량 출혈",
  "spotting",
  "only",
  "both",
  "none today",
  "두 번 다",
  "만",
  "too",
  "also",
  "another",
  "도",
  "더",
  "아침 한약만 먹음, 오후에 좀 피곤하고 아랫배가 살짝 찌릿함",
];

const HEALTH_NUMBERS_AND_DATES = [
  "37.2도",
  "2026-12-01",
  "20261201",
  "Day 42",
  "1-2번",
  "3 pouches",
  "21:00",
  "30분 산책",
  "BMI 23.5",
  "체중 55kg",
  "LH 2.3",
  "체온 36.5도 21:00-22:00",
  "2026.12.01 02:30",
  "AMH 3.2 ng/mL",
  "걸음 10,234보",
  "BP 120/80",
  "Magnesium 300mg",
  "36.5",
  "1234567890.5",
  // "." or "," right after a digit is a decimal/thousands mark, not a label.
  "3.1588-1234",
  "11,588-1234",
  // Slashes, underscores and tildes are phone separators only in the mobile shape.
  "12/01",
  "2026/12/01",
  "2026_12_01",
  "1~2번",
  "+5 1 2",
  "+99 1234 1234 1234 1234",
  // Representative-number shapes followed by a unit or a range are health values.
  "1600-1800kcal",
  "1500-1600보",
  "1500ml",
  "1600-1800 kcal",
  "1600-1700 걸음",
  "칼로리 1600-1800",
  "1500 ~ 1600",
  // A 7-digit "555-1234" is intentionally kept: too ambiguous (counts, codes, ranges).
  "555-1234",
];

const BARE_FACILITY_WORDS = [
  "한의원 다녀옴",
  "병원 감",
  "산부인과 예약",
  "한방병원",
  "의원",
  "대학병원",
  "동네 병원",
  "the clinic",
  "한의원",
  "여성의원",
  "약국",
  "클리닉",
  "동네약국",
  "피부클리닉",
  "2차병원",
  "24시약국",
  "국회의원",
  "University Hospital ER",
  "Dental Clinic",
  "Women's Clinic",
  "The Clinic",
  "Today Clinic visit",
];

const PERSON_TRAPS = [
  "원장님이 맥 짚어줌",
  "선생님",
  "한약",
  "오늘 컨디션",
  "아랫배",
  "손발",
  "속 편함",
  "택배 기사님 연락옴",
  "고객님",
  "손님",
  "마음씨",
  "호박씨",
  "날씨 좋음",
  "김씨",
  "황보님",
  "오늘은 원장님이 맥 짚어줌",
  "오후에 원장님 진료",
  "한약은 원장님이 지어줌",
  "한의원 원장님이 맥 짚어줌",
  "우리 원장님",
  "전문의 선생님",
  "한의사 선생님",
  "한의사 선생님이 말씀하심",
  "의사 상담",
  "의사 선생님",
  "의사 한 명 더",
  "의사 정도면 괜찮음",
  "원장 이야기 들음",
  "의사 진단서 받음",
  "의사 추천함",
  "유명한 선생님",
  "정교수님",
  "이사장님",
  "이 샘플 써봄",
  "이 샘물 마심",
  "땀샘",
  "침샘",
  "쌤통이다",
  "Pilates 선생님",
  "MS diagnosis",
  "dr said rest",
  "200 ms delay",
  // A particle glued to a prefix title is not a name (re-review NIT 1).
  "원장이 맥 짚어줌",
  "원장은 괜찮대",
  "의사도 괜찮대",
  "원장이랑 상담함",
  "의사인 친구가 그럼",
  "의사 권장량 지켜야 함",
  // Hangul or medical words after an English title (re-review NIT 4).
  "doctor 말로는 2주 더 먹으래",
  "dr 말로는 괜찮대",
  "doctor 정말 친절",
  "dr 안 계심",
  "MS Contin",
  "MR Angiography 예정",
];

const ADDRESS_TRAPS = [
  "산책길 30분",
  "출근길 1시간",
  "산책길 2.5km",
  "산책길 30 분 걸림",
  "운동 30분",
  "운동 1-2번",
  "운동 1-2",
  "근력운동 2-3",
  "자동 이체",
  "이동 중",
  "이동 1-2",
  "친구 이동 1-2",
  "심장박동 120-130",
  // Compound activity words + a unit-less range (re-review NIT 2).
  "신체활동 2-3",
  "배변활동 1-2",
  "야외활동 1-2",
  "일상활동 2-3",
  "장활동 1-2",
  "강남구 운동 1-2",
  // The 친구 family is not a district (re-review NIT 3).
  "서울 남자친구랑 만남",
  "부산 여자친구 집",
  "새로 2 받음",
  "따로 2 먹음",
  "버스로 30분",
  "한약 아침저녁으로 2포",
  "물로 2컵",
  "서울 친구랑 만남",
  "서울 다시 감",
  "경기 시작",
  "강남역 2번 출구",
  "강남구 운동",
  "친구 역삼동",
  "운동 [address]",
  "친구 [address]",
  "Took 2 Tylenol, 1 Advil",
  "Day 3, OK 12345",
  "e.g. rest",
  "file.txt",
];

const NORMALIZATION_KEEPS = [
  "ㅠㅠ 소화 안됨 ㅋㅋ",
  "ㅠㅠ 55㎏ 36.5℃",
  "Oral Contraceptive (Stopped)",
  "한약 Batch #1",
  "Inositol",
  "⑩번 ⑳",
  "아침ㅡ점심",
];

describe("scrubText — negative table (must survive unchanged)", () => {
  it.each(SPEC_MAPPING_HINTS)("SPEC §5.1 hint: %s", (text) => {
    expect(scrubText(text, NO_CTX)).toBe(text);
  });
  it.each(HEALTH_NUMBERS_AND_DATES)("health number/date: %s", (text) => {
    expect(scrubText(text, NO_CTX)).toBe(text);
  });
  it.each(BARE_FACILITY_WORDS)("bare facility word: %s", (text) => {
    expect(scrubText(text, NO_CTX)).toBe(text);
  });
  it.each(PERSON_TRAPS)("not a person: %s", (text) => {
    expect(scrubText(text, NO_CTX)).toBe(text);
  });
  it.each(ADDRESS_TRAPS)("not an address: %s", (text) => {
    expect(scrubText(text, NO_CTX)).toBe(text);
  });
  it.each(NORMALIZATION_KEEPS)("normalization keeps: %s", (text) => {
    expect(scrubText(text, NO_CTX)).toBe(text);
  });
  it("leaves the negative table untouched even with a ctx", () => {
    for (const text of [...SPEC_MAPPING_HINTS, ...HEALTH_NUMBERS_AND_DATES, ...PERSON_TRAPS]) {
      expect(scrubText(text, { ...CLINIC_CTX, ...PERSON_CTX })).toBe(text);
    }
  });
});

describe("scrubText — seed notes from db/scenarios.ts", () => {
  for (const name of SCENARIO_NAMES) {
    const scenario = buildScenario(name, "2026-12-01");
    const notes = scenario.logs.map((l) => l.rawNote).filter((n): n is string => n !== null);
    const ctx = buildScrubContext(scenario.regimens);

    it(`${name}: has exactly one clinic note and one phone note`, () => {
      expect(notes.length).toBe(8);
      expect(notes.filter((n) => n.includes(SYNTHETIC_CLINIC_NAME))).toHaveLength(1);
      expect(notes.filter((n) => n.includes(SYNTHETIC_PHONE))).toHaveLength(1);
      expect(ctx.clinicNames).toEqual([SYNTHETIC_CLINIC_NAME]);
    });

    it.each(notes)(`${name}: %s`, (note) => {
      const expected = note.replace(SYNTHETIC_CLINIC_NAME, PLACEHOLDERS.clinic).replace(SYNTHETIC_PHONE, PLACEHOLDERS.phone);
      expect(scrubText(note, ctx)).toBe(expected);
      expect(scrubText(note, NO_CTX)).toBe(expected);
      expect(scrubText(expected, ctx)).toBe(expected);
      expect(findPii(sanitizeNote(note, ctx), ctx)).toEqual([]);
    });
  }
});

/* ------------------------------------------------------------------ */
/* Bypass attempts                                                     */
/* ------------------------------------------------------------------ */

describe("scrubText — bypass attempts", () => {
  // Decision: targeted normalization, not full-string NFKC. Full-width ASCII,
  // small forms, and math alphanumerics are folded to ASCII; every other Unicode
  // decimal digit and single circled digits become ASCII digits; Hangul
  // compatibility jamo (ㅠ, ㅋ) and units (㎏, ℃) are left alone.
  it.each([
    ["full-width digits", "０１０-１２３４-５６７８", "[phone]"],
    ["full-width brackets + digits", "（０２）５５５－１２３４", "[phone]"],
    ["full-width email", "ｊａｎｅ＠ｅｘａｍｐｌｅ．ｃｏｍ", "[email]"],
    ["math bold digits", "𝟎𝟏𝟎-𝟏𝟐𝟑𝟒-𝟓𝟔𝟕𝟖", "[phone]"],
    ["Arabic-Indic digits", "٠١٠-١٢٣٤-٥٦٧٨", "[phone]"],
    ["Extended Arabic-Indic digits", "۰۱۰۱۲۳۴۵۶۷۸", "[phone]"],
    ["circled digits", "⓪①⓪-①②③④-⑤⑥⑦⑧", "[phone]"],
    ["negative circled digits", "⓿❶⓿ ❶❷❸❹ ❺❻❼❽", "[phone]"],
    ["en dashes", "010–1234–5678", "[phone]"],
    ["zero-width space in email", "ja\u200Bne@example.com", "[email]"],
    ["zero-width space in phone", "010\u200B-1234-\u200B5678", "[phone]"],
    ["BOM and word joiner in phone", "\uFEFF010\u20601234\u20605678", "[phone]"],
    ["zero-width space in clinic name", "가상\u200B테스트한의원", "[clinic]"],
    ["phone with spaces", "010 1234 5678", "[phone]"],
    ["phone with NBSP and ideographic space", "010\u00A01234\u3000 5678", "[phone]"],
    ["uppercase email", "JANE@EXAMPLE.COM", "[email]"],
  ])("%s", (_label, input, expected) => {
    expect(scrubText(input, CLINIC_CTX)).toBe(expected);
  });

  it("folds full-width health text, circled list markers and smart punctuation without changing meaning", () => {
    expect(scrubText("３７．２도", NO_CTX)).toBe("37.2도");
    expect(scrubText("① 한약 ② 산책", NO_CTX)).toBe("1 한약 2 산책");
    expect(scrubText("‘Note’ saved — tap", NO_CTX)).toBe("'Note' saved - tap");
    expect(scrubText("3ㅡ4번", NO_CTX)).toBe("3-4번");
  });
});

/* ------------------------------------------------------------------ */
/* Known residuals (pinned so any change is deliberate)                */
/* ------------------------------------------------------------------ */

describe("scrubText — documented heuristic trade-offs", () => {
  it.each([
    ["ambiguous pronoun/surname before a title", "이 선생님이 좋음", "[person] 선생님이 좋음"],
    ["word + 님 shaped like a name", "고양이님", "[person]님"],
    ["herb + 씨 shaped like a name", "구기자씨", "[person]씨"],
  ])("over-redacts (privacy-leaning): %s", (_label, input, expected) => {
    expect(scrubText(input, NO_CTX)).toBe(expected);
  });

  it.each([
    ["given name only + 씨", "지영씨"],
    ["facility name separated by a space", "푸른숲 한의원"],
    ["English name without a title", "Jane Smith called"],
    ["lowercase English facility", "the Mayo clinic"],
    ["ctx name boundary", "Janet Roe"],
    ["ctx name boundary (ASCII)", "Annual checkup"],
    ["comma-separated mobile (residual)", "010,1234,5678"],
    ["colon-separated mobile (residual)", "010:1234:5678"],
    ["mixed separators", "010/1234_5678"],
    ["title glued to a bare surname", "닥터김"],
    ["lowercase non-Korean name after a title", "dr smith"],
  ])("not redacted without ctx (false negative): %s", (_label, input) => {
    expect(scrubText(input, PERSON_CTX)).toBe(input);
  });
});

/* ------------------------------------------------------------------ */
/* buildScrubContext                                                   */
/* ------------------------------------------------------------------ */

describe("buildScrubContext", () => {
  it("trims, dedupes (case/whitespace/punctuation-insensitive), and skips empty values", () => {
    const ctx = buildScrubContext([
      { clinicName: ` ${SYNTHETIC_CLINIC_NAME} ` },
      { clinicName: SYNTHETIC_CLINIC_NAME },
      { clinicName: null },
      { clinicName: "   " },
      { clinicName: "" },
      { clinicName: "가상 테스트 한의원" },
      { clinicName: "가상-테스트·한의원" },
      { clinicName: "Seoul Clinic" },
      { clinicName: "SEOUL clinic" },
    ]);
    expect(ctx).toEqual({ clinicNames: [SYNTHETIC_CLINIC_NAME, "Seoul Clinic"], personNames: [] });
  });

  it("merges extra names after regimen names", () => {
    const ctx = buildScrubContext([{ clinicName: "A Clinic" }], {
      clinicNames: ["B Clinic", " a clinic "],
      personNames: [" Jane ", "", "jane", "박지영"],
    });
    expect(ctx).toEqual({ clinicNames: ["A Clinic", "B Clinic"], personNames: ["Jane", "박지영"] });
  });

  it("accepts extra without clinicNames and no regimens", () => {
    expect(buildScrubContext([], { personNames: ["Jane"] })).toEqual({ clinicNames: [], personNames: ["Jane"] });
    expect(buildScrubContext([])).toEqual({ clinicNames: [], personNames: [] });
  });

  it("ignores names shorter than 2 characters when scrubbing", () => {
    expect(scrubText("한약 A", { clinicNames: ["한", "A", " ", "-·-"], personNames: [] })).toBe("한약 A");
  });
});

/* ------------------------------------------------------------------ */
/* toLlmRegimenSummary                                                 */
/* ------------------------------------------------------------------ */

const REGIMEN: Regimen = {
  id: "123e4567-e89b-42d3-a456-426614174000",
  type: "han_yak",
  label: `${SYNTHETIC_CLINIC_NAME} 한약 Batch #1`,
  clinicName: SYNTHETIC_CLINIC_NAME,
  focusTags: ["warmth", "가상 테스트 한의원 추천", "Dr. Kim pick", "Jane Roe tip"],
  startedAt: "2026-10-07",
  endedAt: "2026-11-05",
  isBaselinePillStop: false,
  notes: "김원장님 010-1234-5678",
  createdAt: "2026-10-07T01:02:03.000Z",
};

describe("toLlmRegimenSummary", () => {
  it("drops id, clinicName, notes, createdAt and scrubs label + focusTags", () => {
    expect(RegimenSchema.parse(REGIMEN)).toEqual(REGIMEN);
    const summary = toLlmRegimenSummary(REGIMEN, PERSON_CTX);
    expect(Object.keys(summary).sort()).toEqual([
      "endedAt",
      "focusTags",
      "isBaselinePillStop",
      "label",
      "startedAt",
      "type",
    ]);
    expect(summary).toEqual({
      type: "han_yak",
      label: "[clinic] 한약 Batch #1",
      focusTags: ["warmth", "[clinic] 추천", "Dr. [person] pick", "[person] tip"],
      startedAt: "2026-10-07",
      endedAt: "2026-11-05",
      isBaselinePillStop: false,
    });
    expect(RegimenSummarySchema.parse(summary)).toEqual(summary);
    const json = JSON.stringify(summary);
    for (const leak of [SYNTHETIC_CLINIC_NAME, REGIMEN.id, "010-1234-5678", "Kim", "Jane"]) expect(json).not.toContain(leak);
    expect(findPii(summary, buildScrubContext([REGIMEN], PERSON_CTX))).toEqual([]);
  });

  it("redacts the regimen's own clinicName even with an empty ctx", () => {
    expect(toLlmRegimenSummary(REGIMEN, NO_CTX).label).toBe("[clinic] 한약 Batch #1");
  });

  it("matches a stored clinic name typed with smart punctuation in the label", () => {
    const stMarys: Regimen = { ...REGIMEN, clinicName: "St. Mary's", label: "St. Mary’s Batch 1", focusTags: [] };
    expect(toLlmRegimenSummary(stMarys, NO_CTX).label).toBe("[clinic] Batch 1");
  });

  it("leaves clean labels untouched", () => {
    const pill: Regimen = {
      ...REGIMEN,
      type: "western_med",
      label: "Oral Contraceptive (Stopped)",
      clinicName: null,
      focusTags: [],
      isBaselinePillStop: true,
      notes: null,
    };
    expect(toLlmRegimenSummary(pill, NO_CTX)).toEqual({
      type: "western_med",
      label: "Oral Contraceptive (Stopped)",
      focusTags: [],
      startedAt: "2026-10-07",
      endedAt: "2026-11-05",
      isBaselinePillStop: true,
    });
  });
});

/* ------------------------------------------------------------------ */
/* sanitizeWindowStats                                                 */
/* ------------------------------------------------------------------ */

const PILL_SUMMARY: RegimenSummary = {
  type: "western_med",
  label: "Oral Contraceptive (Stopped)",
  focusTags: [],
  startedAt: "2025-10-27",
  endedAt: "2026-10-02",
  isBaselinePillStop: true,
};
const BATCH1_SUMMARY: RegimenSummary = {
  type: "han_yak",
  label: "한약 Batch #1 (Dr. Kim)",
  focusTags: ["circulation", "warmth"],
  startedAt: "2026-10-07",
  endedAt: "2026-11-05",
  isBaselinePillStop: false,
};
const BATCH2_SUMMARY: RegimenSummary = {
  type: "han_yak",
  label: `${SYNTHETIC_CLINIC_NAME} 한약 Batch #2`,
  focusTags: ["warmth", "김원장님 추천"],
  startedAt: "2026-11-06",
  endedAt: null,
  isBaselinePillStop: false,
};

const STATS: WindowStats = deepFreeze({
  dateFrom: "2026-11-01",
  dateTo: "2026-11-30",
  totalDaysInWindow: 30,
  daysLogged: 21,
  daysWithoutNaturalBleed: 59,
  anchorType: "pill_stop",
  anchorDate: "2026-10-02",
  guardrailLevel: "none",
  countSuppressedReason: null,
  pillStopDate: "2026-10-02",
  hanYakAdherence: { daysWithAnyDose: 18, daysWithFullTwoDoses: 9, totalPouchesLogged: 28 },
  energyDistribution: { low: 4, steady: 10, good: 5 },
  cycleEvents: [
    { date: "2026-11-12", signal: "spotting" },
    { date: "2026-11-13", signal: "cramps" },
  ],
  constitutionalTrends: {
    firstHalf: {
      dateFrom: "2026-11-01",
      dateTo: "2026-11-15",
      totalDays: 15,
      daysLogged: 10,
      coldHandsFeet: 6,
      lowerAbdomenCold: 4,
      digestionGood: 2,
      sleepGood: 3,
      bloating: 3,
      pelvicTwinge: 1,
    },
    secondHalf: {
      dateFrom: "2026-11-16",
      dateTo: "2026-11-30",
      totalDays: 15,
      daysLogged: 11,
      coldHandsFeet: 3,
      lowerAbdomenCold: 2,
      digestionGood: 5,
      sleepGood: 4,
      bloating: 1,
      pelvicTwinge: 1,
    },
    delta: { coldHandsFeet: -3, lowerAbdomenCold: -2, digestionGood: 3, sleepGood: 1, bloating: -2, pelvicTwinge: 0 },
    rateDelta: {
      coldHandsFeet: -0.33,
      lowerAbdomenCold: -0.22,
      digestionGood: 0.25,
      sleepGood: 0.06,
      bloating: -0.21,
      pelvicTwinge: null,
    },
  },
  supplementDays: [
    { name: "Inositol", days: 9 },
    { name: `${SYNTHETIC_CLINIC_NAME} tea`, days: 2 },
    { name: "Vitamin D", days: 2 },
  ],
  activeRegimens: [PILL_SUMMARY, BATCH2_SUMMARY],
  regimenChanges: [
    { date: "2026-11-05", kind: "ended", regimen: BATCH1_SUMMARY },
    { date: "2026-11-06", kind: "started", regimen: BATCH2_SUMMARY },
  ],
} satisfies WindowStats);

const STATS_CTX = buildScrubContext([{ clinicName: SYNTHETIC_CLINIC_NAME }]);

describe("sanitizeWindowStats", () => {
  it("returns a deep copy with only free-text fields scrubbed", () => {
    expect(WindowStatsSchema.parse(STATS)).toEqual(STATS);
    const before = JSON.stringify(STATS);
    const out = sanitizeWindowStats(STATS, STATS_CTX);

    const expected = structuredClone(STATS) as WindowStats;
    expected.supplementDays[1].name = "[clinic] tea";
    expected.activeRegimens[1].label = "[clinic] 한약 Batch #2";
    expected.activeRegimens[1].focusTags = ["warmth", "[person]원장님 추천"];
    expected.regimenChanges[0].regimen.label = "한약 Batch #1 (Dr. [person])";
    expected.regimenChanges[1].regimen.label = "[clinic] 한약 Batch #2";
    expected.regimenChanges[1].regimen.focusTags = ["warmth", "[person]원장님 추천"];
    expect(out).toEqual(expected);

    expect(JSON.stringify(STATS)).toBe(before);
    expect(out).not.toBe(STATS);
    expect(out.hanYakAdherence).not.toBe(STATS.hanYakAdherence);
    expect(out.cycleEvents).not.toBe(STATS.cycleEvents);
    expect(out.cycleEvents[0]).not.toBe(STATS.cycleEvents[0]);
    expect(out.constitutionalTrends.firstHalf).not.toBe(STATS.constitutionalTrends.firstHalf);
    expect(out.constitutionalTrends.rateDelta).not.toBe(STATS.constitutionalTrends.rateDelta);
    expect(out.activeRegimens[0]).not.toBe(STATS.activeRegimens[0]);
    expect(out.activeRegimens[0].focusTags).not.toBe(STATS.activeRegimens[0].focusTags);
    expect(out.regimenChanges[0].regimen).not.toBe(STATS.regimenChanges[0].regimen);

    expect(WindowStatsSchema.parse(out)).toEqual(out);
    expect(JSON.stringify(out)).not.toContain(SYNTHETIC_CLINIC_NAME);
  });

  it("copies countSuppressedReason through unchanged", () => {
    const suppressed: WindowStats = { ...STATS, guardrailLevel: "none", countSuppressedReason: "active_pill_regimen" };
    const out = sanitizeWindowStats(suppressed, STATS_CTX);
    expect(out.countSuppressedReason).toBe("active_pill_regimen");
    expect(WindowStatsSchema.parse(out)).toEqual(out);
    expect(sanitizeWindowStats(STATS, STATS_CTX).countSuppressedReason).toBeNull();
  });

  it("drops unknown keys, such as a stray clinicName, from every nested object", () => {
    const polluted = {
      ...STATS,
      userId: "00000000-0000-0000-0000-000000000001",
      activeRegimens: [{ ...BATCH2_SUMMARY, id: REGIMEN.id, clinicName: SYNTHETIC_CLINIC_NAME, notes: "x" }],
      regimenChanges: [],
    } as unknown as WindowStats;
    const out = sanitizeWindowStats(polluted, NO_CTX);
    expect(Object.keys(out)).not.toContain("userId");
    expect(Object.keys(out.activeRegimens[0]).sort()).toEqual(Object.keys(PILL_SUMMARY).sort());
    expect(JSON.stringify(out)).not.toContain(SYNTHETIC_CLINIC_NAME);
    expect(findPii(out, NO_CTX)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* sanitizeDayContext                                                  */
/* ------------------------------------------------------------------ */

const LOG: DailyLog = deepFreeze({
  logDate: "2026-11-30",
  hanYakDoses: 1,
  cycleSignal: "cramps",
  energyLevel: 2,
  bodySignals: {
    cold_hands_feet: true,
    lower_abdomen_cold: false,
    digestion: "poor",
    sleep: "ok",
    bloating: true,
    pelvic_twinge: true,
    acne_flare: false,
    mood: "김원장님 말씀에 안심 010-1234-5678",
  },
  supplementsTaken: ["Inositol", `${SYNTHETIC_CLINIC_NAME} tea`],
  rawNote: `  ${SYNTHETIC_CLINIC_NAME} 다녀옴,\n\n 저녁 한약도 먹음  `,
  llmParsedJson: {
    han_yak_count: 1,
    han_yak_scope: "additional",
    cycle_signal: "cramps",
    energy_level: 2,
    body_signals: { pelvic_twinge: true },
    supplements_taken: [],
    confidence_note: null,
  },
  userVerified: false,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T12:00:00.000Z",
} satisfies DailyLog);

describe("sanitizeDayContext", () => {
  it("maps null to null", () => {
    expect(sanitizeDayContext(null, STATS_CTX)).toBeNull();
  });

  it("maps fields, scrubs mood / supplements / priorNote, and adds no extra keys", () => {
    expect(DailyLogSchema.parse(LOG)).toEqual(LOG);
    const out = sanitizeDayContext(LOG, STATS_CTX);
    expect(out).toEqual({
      hanYakDoses: 1,
      cycleSignal: "cramps",
      energyLevel: 2,
      bodySignals: {
        cold_hands_feet: true,
        lower_abdomen_cold: false,
        digestion: "poor",
        sleep: "ok",
        bloating: true,
        pelvic_twinge: true,
        acne_flare: false,
        mood: "[person]원장님 말씀에 안심 [phone]",
      },
      supplementsTaken: ["Inositol", "[clinic] tea"],
      priorNote: "[clinic] 다녀옴, 저녁 한약도 먹음",
    });
    expect(Object.keys(out ?? {}).sort()).toEqual([
      "bodySignals",
      "cycleSignal",
      "energyLevel",
      "hanYakDoses",
      "priorNote",
      "supplementsTaken",
    ]);
    const json = JSON.stringify(out);
    for (const leak of ["2026-11-30", "llmParsedJson", "userVerified", "createdAt", SYNTHETIC_CLINIC_NAME, "010-1234-5678"]) {
      expect(json).not.toContain(leak);
    }
  });

  it("returns priorNote null for a missing or blank note and drops unknown body-signal keys", () => {
    const sparse = {
      ...LOG,
      hanYakDoses: null,
      cycleSignal: "none",
      energyLevel: null,
      bodySignals: { clinic_name: SYNTHETIC_CLINIC_NAME },
      supplementsTaken: [],
      rawNote: null,
    } as unknown as DailyLog;
    expect(sanitizeDayContext(sparse, NO_CTX)).toEqual({
      hanYakDoses: null,
      cycleSignal: "none",
      energyLevel: null,
      bodySignals: {},
      supplementsTaken: [],
      priorNote: null,
    });
    expect(sanitizeDayContext({ ...sparse, rawNote: " \n\t " }, NO_CTX)?.priorNote).toBeNull();
  });

  it("keeps the NEWEST part of a long stored note (appends), with a leading ellipsis", () => {
    const oldest = `아침 한약 먹음 ${"오전 기록 ".repeat(200)}`;
    const middle = `점심 ${SYNTHETIC_CLINIC_NAME} 다녀옴 ${"오후 기록 ".repeat(200)}`;
    const newest = `저녁 한약도 먹음, 원장님 ${SYNTHETIC_PHONE} 연락 주심`;
    const rawNote = [oldest, middle, newest].join("\n");
    expect(rawNote.length).toBeGreaterThan(RAW_NOTE_MAX_CHARS);
    const prior = sanitizeDayContext({ ...LOG, rawNote }, STATS_CTX)?.priorNote ?? "";
    expect(prior.length).toBeLessThanOrEqual(RAW_NOTE_MAX_CHARS);
    expect(prior.startsWith(SNIPPET_ELLIPSIS)).toBe(true);
    expect(prior.endsWith("저녁 한약도 먹음, 원장님 [phone] 연락 주심")).toBe(true);
    expect(prior).toContain("[clinic] 다녀옴");
    expect(prior).not.toContain("아침 한약 먹음");
    expect(findPii(prior, STATS_CTX)).toEqual([]);
    // A note that fits is passed through like sanitizeNote.
    expect(sanitizeDayContext({ ...LOG, rawNote: newest }, STATS_CTX)?.priorNote).toBe(sanitizeNote(newest, STATS_CTX));
  });
});

/* ------------------------------------------------------------------ */
/* findPii / assertNoPii                                               */
/* ------------------------------------------------------------------ */

const FIND_CTX: ScrubContext = { clinicNames: [SYNTHETIC_CLINIC_NAME], personNames: ["Jane Roe"] };

describe("findPii", () => {
  it.each([
    ["email", "jane.doe@example.com", "email"],
    ["phone", "010-1234-5678", "phone"],
    ["representative number", "1644-1234", "phone"],
    ["uuid", "123e4567-e89b-12d3-a456-426614174000", "uuid"],
    ["hyphenless uuid", "0123456789abcdef0123456789abcdef", "uuid"],
    ["rrn", "900101-1234567", "rrn"],
    ["link", "https://example.com/a", "link"],
    ["known clinic", "가상 테스트 한의원", "known_clinic"],
    ["known clinic, punctuation", "가상_테스트-한의원", "known_clinic"],
    ["known person", "jane roe", "known_person"],
    ["KR address", "테헤란로 123", "address"],
    ["US address", "123 Main St", "address"],
  ])("detects %s without returning the value", (_label, value, category) => {
    const result = findPii({ note: `x ${value} y` }, FIND_CTX);
    expect(result).toEqual([category]);
    expect(JSON.stringify(result)).not.toContain(value);
  });

  it("walks nested arrays and objects and returns sorted unique categories", () => {
    const payload = {
      a: [{ b: [{ c: "010-1234-5678" }, "jane@x.com"] }],
      d: { e: { f: ["010 9999 8888", "https://x.kr"] } },
    };
    expect(findPii(payload, NO_CTX)).toEqual(["email", "link", "phone"]);
  });

  it.each(FORBIDDEN_PAYLOAD_KEYS.map((k) => [k]))("reports forbidden key %s by name", (key) => {
    const result = findPii({ deep: [{ [key]: null }] }, NO_CTX);
    expect(result).toEqual([`forbidden_key:${key}`]);
  });

  it("matches forbidden keys case-insensitively and reports the canonical name", () => {
    expect(findPii({ UserId: "x", CLINIC_NAME: "y", Notes: "z" }, NO_CTX)).toEqual([
      "forbidden_key:clinic_name",
      "forbidden_key:notes",
      "forbidden_key:userId",
    ]);
  });

  it("allows the recommended noteSnippets key", () => {
    expect(findPii({ noteSnippets: ["저녁 한약도 먹음"] }, NO_CTX)).toEqual([]);
  });

  it.each(REP_AFTER_PUNCT.map(([v]) => [v]))("detects a representative number after punctuation: %s", (value) => {
    const result = findPii({ note: value }, NO_CTX);
    expect(result).toEqual(["phone"]);
    expect(JSON.stringify(result)).not.toContain("1234");
  });

  it("scans object keys and numbers too", () => {
    expect(findPii({ "jane@x.com": 1 }, NO_CTX)).toEqual(["email"]);
    expect(findPii({ n: 9001011234567 }, NO_CTX)).toEqual(["rrn"]);
    expect(findPii(9001011234567n, NO_CTX)).toEqual(["rrn"]);
  });

  it("scans what would actually be serialized (toJSON)", () => {
    const sneaky = { stats: "ok", toJSON: () => ({ phone: "010-1234-5678" }) };
    expect(findPii(sneaky, NO_CTX)).toEqual(["phone"]);
    expect(findPii({ nested: { toJSON: () => "jane@x.com" } }, NO_CTX)).toEqual(["email"]);
  });

  it("still scans Map and Set contents, which JSON.stringify would drop as {}", () => {
    expect(JSON.stringify(new Map([["k", "v"]]))).toBe("{}");
    expect(findPii({ m: new Map([["mobile", "010-1234-5678"]]) }, NO_CTX)).toEqual(["phone"]);
    expect(findPii(new Map([["jane@x.com", 1]]), NO_CTX)).toEqual(["email"]);
    expect(findPii({ s: new Set(["https://x.kr"]) }, NO_CTX)).toEqual(["link"]);
  });

  it.each([
    ["empty object", {}],
    ["empty array", []],
    ["null", null],
    ["undefined", undefined],
    ["boolean", true],
    ["number", 42.5],
    ["empty string", ""],
    ["function", () => "010-1234-5678"],
    ["placeholders only", "[clinic] [person]원장님 [phone] [email] [address] [id] [link]"],
    ["SPEC hints", SPEC_MAPPING_HINTS],
    ["health numbers", HEALTH_NUMBERS_AND_DATES],
    ["heuristic-only categories are scrub-only", "푸른숲한의원 김원장님"],
    ["clean window stats", sanitizeWindowStats(STATS, STATS_CTX)],
  ])("returns [] for %s", (_label, payload) => {
    expect(findPii(payload, FIND_CTX)).toEqual([]);
  });

  it("handles cyclic payloads", () => {
    const a: Record<string, unknown> = { ok: "아침 한약만 먹음" };
    a.self = a;
    a.list = [a, { back: a }];
    expect(findPii(a, NO_CTX)).toEqual([]);
    a.leak = "010-1234-5678";
    expect(findPii(a, NO_CTX)).toEqual(["phone"]);
  });

  it("returns [] for an LLM payload built from sanitize output", () => {
    const payload = {
      stats: sanitizeWindowStats(STATS, STATS_CTX),
      todaySoFar: sanitizeDayContext(LOG, STATS_CTX),
      regimen: toLlmRegimenSummary(REGIMEN, PERSON_CTX),
      noteSnippets: [
        sanitizeNote(`${SYNTHETIC_CLINIC_NAME} 김원장님 ${SYNTHETIC_PHONE} jane@x.com 테헤란로 123 (02) 555-1234 1588-1234`, STATS_CTX),
      ],
    };
    expect(findPii(payload, { ...STATS_CTX, ...PERSON_CTX })).toEqual([]);
  });

  it("flags the raw (unsanitized) entities", () => {
    expect(findPii({ stats: STATS, log: LOG, regimen: REGIMEN }, STATS_CTX)).toEqual([
      "forbidden_key:clinicName",
      "forbidden_key:id",
      "forbidden_key:notes",
      "known_clinic",
      "phone",
      "uuid",
    ]);
  });
});

describe("assertNoPii / PiiLeakError", () => {
  it("throws PiiLeakError listing categories only", () => {
    const secretEmail = "jane.doe@example.com";
    const payload = { note: `call 010-1234-5678 or ${secretEmail}`, clinicName: SYNTHETIC_CLINIC_NAME };
    let caught: unknown;
    try {
      assertNoPii(payload, FIND_CTX);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PiiLeakError);
    expect(caught).toBeInstanceOf(Error);
    const error = caught as PiiLeakError;
    expect(error.name).toBe("PiiLeakError");
    expect(error.categories).toEqual(["email", "forbidden_key:clinicName", "known_clinic", "phone"]);
    expect(error.message).toBe("PII detected in LLM payload: email, forbidden_key:clinicName, known_clinic, phone");
    for (const leak of [secretEmail, "010-1234-5678", SYNTHETIC_CLINIC_NAME]) {
      expect(error.message).not.toContain(leak);
      expect(JSON.stringify(error.categories)).not.toContain(leak);
    }
  });

  it("does not throw on clean input", () => {
    expect(() => assertNoPii({ stats: sanitizeWindowStats(STATS, STATS_CTX), hint: "저녁 한약도 먹음" }, NO_CTX)).not.toThrow();
  });

  it("copies the categories array", () => {
    const categories = ["phone"];
    const error = new PiiLeakError(categories);
    categories.push("email");
    expect(error.categories).toEqual(["phone"]);
  });
});

/* ------------------------------------------------------------------ */
/* sanitizeNote                                                        */
/* ------------------------------------------------------------------ */

const MAX = RAW_NOTE_MAX_CHARS;

describe("sanitizeNote", () => {
  it("collapses whitespace and trims", () => {
    expect(sanitizeNote("  아침   한약만\n\n먹음 \u3000\t ", NO_CTX)).toBe("아침 한약만 먹음");
    expect(sanitizeNote("a \u200B b", NO_CTX)).toBe("a b");
    expect(sanitizeNote("   ", NO_CTX)).toBe("");
  });

  it("scrubs before collapsing the final text", () => {
    expect(sanitizeNote(`  ${SYNTHETIC_CLINIC_NAME}\n다녀옴  010\n1234\n5678 `, STATS_CTX)).toBe("[clinic] 다녀옴 [phone]");
  });

  it("keeps text at the cap unchanged", () => {
    const text = "a".repeat(MAX);
    expect(sanitizeNote(text, NO_CTX)).toBe(text);
  });

  it("caps at RAW_NOTE_MAX_CHARS", () => {
    const out = sanitizeNote("가".repeat(MAX + 10), NO_CTX);
    expect(out).toBe("가".repeat(MAX));
  });

  it("does not split a surrogate pair", () => {
    const out = sanitizeNote(`${"a".repeat(MAX - 1)}😀b`, NO_CTX);
    expect(out).toBe("a".repeat(MAX - 1));
  });

  it("drops a placeholder the cap would split, and trims the cut", () => {
    const out = sanitizeNote(`${"x".repeat(MAX - 4)} 010-1234-5678`, NO_CTX);
    expect(out).toBe("x".repeat(MAX - 4));
  });

  it("keeps a phone whose raw text ends exactly at the cap, redacted", () => {
    // NIT 9 changed the order to cap RAW text before scrubbing; this replaces the
    // old "placeholder ends exactly at the scrubbed cap" case.
    const out = sanitizeNote(`${"x".repeat(MAX - 14)} 010-1234-5678 extra`, NO_CTX);
    expect(out).toBe(`${"x".repeat(MAX - 14)} [phone]`);
  });

  it("keeps a bracket that is not a placeholder", () => {
    const out = sanitizeNote(`${"x".repeat(MAX - 2)} [ abc`, NO_CTX);
    expect(out).toBe(`${"x".repeat(MAX - 2)} [`);
  });

  it("a cut never exposes partial PII", () => {
    const out = sanitizeNote(`${"x".repeat(MAX - 6)} 010-1234-5678`, NO_CTX);
    expect(out).not.toMatch(/\d/);
  });

  it.each([
    [" 010 1234 5678", /\d/u],
    [" (02) 555-1234", /\d/u],
    [" jane.doe@example.com", /@|jane/u],
    [" https://x.com/abc", /https|x\.com/u],
    [" 900101-1234567", /\d/u],
    [" 가상 테스트 한의원", /가상|테스트/u],
    [" Dr. Kim Jiyoung", /Kim|Jiyoung/u],
  ])("never leaves a fragment of %s at any cut position", (tail, leak) => {
    for (let shift = 0; shift <= tail.length + 1; shift++) {
      const out = sanitizeNote(`${"x".repeat(MAX - shift)}${tail} end`, CLINIC_CTX);
      expect(out.slice(MAX - shift - 1)).not.toMatch(leak);
      expect(findPii(out, CLINIC_CTX)).toEqual([]);
    }
  });

  it("never turns a clean note cut at the cap into an address- or phone-shaped tail", () => {
    const corpus = "산책길 30분 운동 1-2번 1600-1800kcal 2026-12-01 21:00 체중 55kg LH 2.3 공원길 30 분 걸음 10234보 ";
    for (let shift = 0; shift < 80; shift++) {
      const out = sanitizeNote(`${"x".repeat(MAX - 60 + shift)} ${corpus.repeat(3)}`, NO_CTX);
      expect(out.length).toBeLessThanOrEqual(MAX);
      expect(out).not.toMatch(/\[(phone|address|id|link|email|person|clinic)\]/u);
      expect(findPii(out, NO_CTX)).toEqual([]);
    }
  });

  it.each([
    ["clean short", "아침 한약만 먹음, 오후에 좀 피곤함"],
    ["PII short", `${SYNTHETIC_CLINIC_NAME} 김원장님 010-1234-5678 테헤란로 123`],
    ["long clean", "산책길 30분 운동 1-2번 ".repeat(200)],
    ["long PII", `${SYNTHETIC_CLINIC_NAME} 010-1234-5678 `.repeat(150)],
    ["placeholders lengthen the text", "Dr. Li ".repeat(300)],
    ["long phones", "010-1234-5678 ".repeat(200)],
    ["long Hangul run", "가".repeat(MAX + 10)],
  ])("is idempotent: %s", (_label, note) => {
    const once = sanitizeNote(note, STATS_CTX);
    expect(once.length).toBeLessThanOrEqual(MAX);
    expect(sanitizeNote(once, STATS_CTX)).toBe(once);
  });

  it("shrinks the raw cap when placeholders lengthen the note, keeping most of it", () => {
    const out = sanitizeNote("Dr. Li ".repeat(300), NO_CTX);
    expect(out.length).toBeLessThanOrEqual(MAX);
    expect(out.length).toBeGreaterThan(MAX * 0.9);
    expect(out).not.toContain("Li");
  });

  it("keeps complete phones before the cut", () => {
    const out = sanitizeNote("010-1234-5678 ".repeat(200), NO_CTX);
    expect(out.length).toBeGreaterThan(MAX / 2);
    expect(out).toMatch(/^(\[phone\] )+\[phone\]$/u);
  });
});

describe("scrubText — performance guard", () => {
  // Wall-clock ceilings are generous to avoid CI flakes (raised from 1000 ms to
  // 2000 ms in the M2 reviewer batch); the real guard is that every regex is
  // linear-time, which the whitespace-run test below checks tightly.
  it.each([
    ["long mixed note", "오늘 운동 30분 가상테스트한의원 원장님 Dr. Kim 010-1234-5678 테헤란로 123 서울시 강남구 jane@x.com ".repeat(300)],
    ["long region chain", `${"서울 ".repeat(5000)}강남구`],
    ["long whitespace before digits", `${" ".repeat(20000)}010`],
    ["long capitalized words", `${"A ".repeat(10000)}Clinic`],
    ["long Hangul run", `${"김".repeat(20000)}님`],
  ])("%s finishes quickly", (_label, text) => {
    const start = performance.now();
    scrubText(text, CLINIC_CTX);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it.each([
    ["010", "x"],
    ["+82", "x"],
    ["82", "x"],
    ["(02)", "x"],
    ["1588", "x"],
    ["Dr.", "x"],
    ["원장", "김"],
  ])("a 20k whitespace run after %s stays linear (< 100 ms) in scrubText and findPii", (head, tail) => {
    const text = `${head}${" ".repeat(20000)}${tail}`;
    const start = performance.now();
    scrubText(text, NO_CTX);
    findPii(text, NO_CTX);
    expect(performance.now() - start).toBeLessThan(100);
  });
});

/* ------------------------------------------------------------------ */
/* M3: branded types, canonical JSON, payloads, note snippets          */
/* ------------------------------------------------------------------ */

describe("branded sanitized types (compile-time)", () => {
  it("sanitize outputs are SanitizedText and still plain strings; raw values cannot pose as them", () => {
    const text: SanitizedText = scrubText("Dr. Kim 010-1234-5678", NO_CTX);
    const note: SanitizedText = sanitizeNote("  저녁 한약도 먹음  ", NO_CTX);
    const plain: string = text;
    expect(plain).toBe("Dr. [person] [phone]");
    expect(note).toBe("저녁 한약도 먹음");
    expect(typeof text).toBe("string");

    // @ts-expect-error a raw string is not SanitizedText
    const forgedText: SanitizedText = "raw note";
    // @ts-expect-error a hand-built object is not a SanitizedLlmPayload
    const forgedPayload: SanitizedLlmPayload = { json: "{}" };
    expect([forgedText, forgedPayload]).toHaveLength(2);
  });
});

describe("canonicalJson", () => {
  it("sorts keys at every depth, keeps array order, and ignores insertion order", () => {
    const a = { b: 1, a: { d: [3, { z: 1, y: 2 }], c: "x" } };
    const b = { a: { c: "x", d: [3, { y: 2, z: 1 }] }, b: 1 };
    expect(canonicalJson(a)).toBe('{"a":{"c":"x","d":[3,{"y":2,"z":1}]},"b":1}');
    expect(canonicalJson(b)).toBe(canonicalJson(a));
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]));
  });

  it("is a JSON round-trip: -0 → 0, NaN → null, undefined dropped, toJSON applied", () => {
    const withToJson = { toJSON: () => ({ k: "v" }) };
    expect(canonicalJson({ n: -0, m: NaN, u: undefined, t: withToJson, list: [-0] })).toBe(
      '{"list":[0],"m":null,"n":0,"t":{"k":"v"}}',
    );
    expect(Object.is(JSON.parse(canonicalJson({ n: -0 })).n, -0)).toBe(false);
    expect(canonicalJson("x")).toBe('"x"');
    expect(canonicalJson(null)).toBe("null");
  });

  it('keeps a "__proto__" key as data', () => {
    expect(canonicalJson(JSON.parse('{"__proto__":{"x":1},"a":2}'))).toBe('{"__proto__":{"x":1},"a":2}');
  });

  it("throws TypeError for values JSON cannot represent", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => canonicalJson(undefined)).toThrow(TypeError);
    expect(() => canonicalJson(() => 1)).toThrow(TypeError);
    expect(() => canonicalJson(cyclic)).toThrow(TypeError);
    expect(() => canonicalJson({ big: BigInt(1) })).toThrow(TypeError);
  });
});

describe("toSanitizedLlmPayload / assertSanitizedPayload", () => {
  it("brands canonical JSON of the value, frozen", () => {
    const payload = toSanitizedLlmPayload({ z: -0, task: "parse_note", note: "저녁 한약도 먹음" }, CLINIC_CTX);
    expect(payload.json).toBe('{"note":"저녁 한약도 먹음","task":"parse_note","z":0}');
    expect(Object.isFrozen(payload)).toBe(true);
    expect(Object.keys(payload)).toEqual(["json"]);
    expect(() => assertSanitizedPayload(payload)).not.toThrow();
  });

  it.each([
    ["a phone number", { note: "call 010-1234-5678" }, ["phone"]],
    ["a stored clinic name (via ctx)", { noteSnippets: [{ date: "2026-11-30", text: "가상 테스트 한의원 다녀옴" }] }, ["known_clinic"]],
    ["a forbidden key", { notes: "fine text" }, ["forbidden_key:notes"]],
    ["an epoch timestamp (seconds)", { createdAt: 1764500000 }, ["phone"]],
  ])("throws PiiLeakError (categories only) for %s", (_label, value, categories) => {
    let error: unknown;
    try {
      toSanitizedLlmPayload(value, CLINIC_CTX);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(PiiLeakError);
    expect((error as PiiLeakError).categories).toEqual(categories);
    expect((error as Error).message).not.toMatch(/010-1234-5678|가상|fine text|1764500000/u);
  });

  it("throws TypeError for a value that is not JSON-serializable", () => {
    expect(() => toSanitizedLlmPayload(undefined, NO_CTX)).toThrow(TypeError);
  });

  it("rejects a look-alike payload that toSanitizedLlmPayload did not build", () => {
    const forged = Object.freeze({ json: '{"note":"hi"}' }) as unknown as SanitizedLlmPayload;
    expect(() => assertSanitizedPayload(forged)).toThrow(PiiLeakError);
    try {
      assertSanitizedPayload(forged);
    } catch (err) {
      expect((err as PiiLeakError).categories).toEqual(["unverified_payload"]);
    }
  });

  it("re-checks with a copy of the build-time context (later ctx mutation has no effect)", () => {
    const names = ["Other Clinic Name"];
    const ctx: ScrubContext = { clinicNames: names };
    const payload = toSanitizedLlmPayload({ note: "Sunny Clinic visit" }, ctx);
    names.push("Sunny Clinic");
    expect(() => assertSanitizedPayload(payload)).not.toThrow();
    const noNames = toSanitizedLlmPayload({ note: "plain" }, {});
    expect(() => assertSanitizedPayload(noNames)).not.toThrow();
  });
});

describe("sanitizeNoteSnippet", () => {
  it("returns sanitizeNote unchanged when it fits", () => {
    const raw = `  ${SYNTHETIC_CLINIC_NAME} 다녀옴,\n 저녁 한약도 먹음 `;
    expect(sanitizeNoteSnippet(raw, CLINIC_CTX, 280)).toBe(sanitizeNote(raw, CLINIC_CTX));
    expect(sanitizeNoteSnippet("abc", NO_CTX, 3)).toBe("abc");
  });

  it.each<[label: string, raw: string, max: number, expected: string, ctx?: ScrubContext]>([
    ["cuts at the last space (whole words) and appends an ellipsis", "aaa bbb ccc ddd eee", 12, "aaa bbb ccc…"],
    ["hard-cuts when the last space would waste over half the budget", `a ${"b".repeat(30)}`, 10, "a bbbbbbb…"],
    ["never splits a surrogate pair", "😀".repeat(10), 6, "😀😀…"],
    ["never cuts inside a placeholder", `가나${SYNTHETIC_CLINIC_NAME}다라마`, 7, "가나…", CLINIC_CTX],
    ["keeps a whole placeholder before a hard cut", `${SYNTHETIC_CLINIC_NAME}가나다라마바사아자`, 12, "[clinic]가나다…", CLINIC_CTX],
    ["ignores a placeholder after a hard cut", `가나다라마바사아자차${SYNTHETIC_CLINIC_NAME}`, 6, "가나다라마…", CLINIC_CTX],
    ["re-scrubs a prefix that forms a new PII shape", "1588-1234 ~ 1600 range note", 12, "[phone] ~…"],
    ["shrinks again when the re-scrub grows the text", "ab.krill", 6, "ab.k…"],
    ["degrades to the ellipsis alone", "ab.krill", 1, SNIPPET_ELLIPSIS],
  ])("%s", (_label, raw, max, expected, ctx = NO_CTX) => {
    const out = sanitizeNoteSnippet(raw, ctx, max);
    expect(out).toBe(expected);
    expect(out.length).toBeLessThanOrEqual(max);
    expect(findPii(out, ctx)).toEqual([]);
  });

  it("caps long seed-like notes at the budget without leaking", () => {
    const raw = `${SYNTHETIC_CLINIC_NAME} 원장님 Dr. Kim ${SYNTHETIC_PHONE} `.repeat(40);
    const out = sanitizeNoteSnippet(raw, CLINIC_CTX, 280);
    expect(out.length).toBeLessThanOrEqual(280);
    expect(out.endsWith(SNIPPET_ELLIPSIS)).toBe(true);
    expect(findPii(out, CLINIC_CTX)).toEqual([]);
    expect(out).not.toContain(SYNTHETIC_CLINIC_NAME);
  });

  it.each([0, -1, 2.5, Number.NaN])("rejects maxChars %s", (max) => {
    expect(() => sanitizeNoteSnippet("note", NO_CTX, max)).toThrow(RangeError);
  });
});

describe("sanitizeNoteTail", () => {
  it("returns sanitizeNote unchanged when it fits", () => {
    const raw = `  ${SYNTHETIC_CLINIC_NAME} 다녀옴,\n 저녁 한약도 먹음 `;
    expect(sanitizeNoteTail(raw, CLINIC_CTX, 280)).toBe(sanitizeNote(raw, CLINIC_CTX));
    expect(sanitizeNoteTail("abc", NO_CTX, 3)).toBe("abc");
  });

  it.each<[label: string, raw: string, max: number, expected: string, ctx?: ScrubContext]>([
    ["starts on a word boundary that is already there", "aaa bbb ccc ddd eee", 12, "…ccc ddd eee"],
    ["moves to the next word start (whole words)", "aaa bbb ccc ddd eee", 11, "…ddd eee"],
    ["hard-cuts when the next space would waste over half the budget", `${"b".repeat(30)} a`, 10, "…bbbbbbb a"],
    ["never starts on the low half of a surrogate pair", "😀".repeat(10), 6, "…😀😀"],
    ["never starts inside a placeholder", `다라마${SYNTHETIC_CLINIC_NAME}가나다`, 8, "…가나다", CLINIC_CTX],
    ["keeps a whole placeholder after the cut", `가나다라마바사아자차${SYNTHETIC_CLINIC_NAME}가나`, 12, "…차[clinic]가나", CLINIC_CTX],
    ["drops a placeholder before the cut", `${SYNTHETIC_CLINIC_NAME}가나다라마바사아자차`, 6, "…바사아자차", CLINIC_CTX],
    ["re-scrubs a suffix that forms a new PII shape", "x 1234567890123456789", 14, "…[id]"],
    ["shrinks again when the re-scrub grows the text", "zzzzzzzzXAl", 3, "…l", { personNames: ["Al"] }],
    ["degrades to the ellipsis alone", "ab.krill", 1, SNIPPET_ELLIPSIS],
  ])("%s", (_label, raw, max, expected, ctx = NO_CTX) => {
    const out = sanitizeNoteTail(raw, ctx, max);
    expect(out).toBe(expected);
    expect(out.length).toBeLessThanOrEqual(max);
    expect(findPii(out, ctx)).toEqual([]);
  });

  it("scrubs the whole note before cutting, so a split trigger cannot leak a name", () => {
    // The cut lands between "Dr." and "Kim"; scrubbing first keeps "Kim" redacted.
    const out = sanitizeNoteTail("memo Dr. Kim said hi", NO_CTX, 18);
    expect(out).toBe("…[person] said hi");
    expect(out).not.toContain("Kim");
  });

  it.each([0, -1, 2.5, Number.NaN])("rejects maxChars %s", (max) => {
    expect(() => sanitizeNoteTail("note", NO_CTX, max)).toThrow(RangeError);
  });
});
