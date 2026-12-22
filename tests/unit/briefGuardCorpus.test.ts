/**
 * Pinned adversarial corpus for the brief output guard (M3 Reviewer round 2,
 * BLOCKER 1). Seeded from the reviewer's probe files, then extended with fresh
 * phrasings. Every REJECT entry must fail guardNarrative; every CALM entry
 * must pass. KNOWN_OVER_REJECTIONS pins calm sentences the stricter rules
 * reject on purpose (the template is served instead), so the trade-off is
 * visible and counted.
 *
 * The allowance is the real one runBrief uses: narrativeAllowance over the
 * payload prepareBrief builds from FIXTURE_STATS. Its numbers are
 * {0, 1, 2, 3, 4, 5, 6, 9, 11, 12, 15, 19, 22, 30, 31}; the number entries
 * below use values outside that set.
 *
 * REVIEWER_ROUND3_MISSES pins every narrative the M3 round 3 re-review got
 * past the guard, verbatim, under the reviewer's own allowance (REVIEW_ALLOWANCE:
 * a 30-day OB/GYN payload over the guardrail-92 seed).
 */
import { describe, expect, it } from "vitest";
import { buildScenario } from "@/db/scenarios";
import { guardNarrative, narrativeAllowance, prepareBrief, type BriefKind } from "@/lib/ai/generateBrief";
import { buildScrubContext } from "@/lib/ai/sanitize";
import { addDays } from "@/lib/domain/dates";
import { computeWindowStats } from "@/lib/domain/stats";
import { WindowStatsSchema, type DailyLog, type IsoDate, type Language, type Regimen } from "@/lib/domain/types";

const FIXTURE_STATS = WindowStatsSchema.parse({
  dateFrom: "2026-11-22",
  dateTo: "2026-12-21",
  totalDaysInWindow: 30,
  daysLogged: 22,
  daysWithoutNaturalBleed: 60,
  anchorType: "pill_stop",
  anchorDate: "2026-10-22",
  guardrailLevel: "none",
  countSuppressedReason: null,
  pillStopDate: "2026-10-22",
  hanYakAdherence: { daysWithAnyDose: 19, daysWithFullTwoDoses: 11, totalPouchesLogged: 31 },
  energyDistribution: { low: 2, steady: 9, good: 5 },
  cycleEvents: [{ date: "2026-12-03", signal: "spotting" }],
  constitutionalTrends: {
    firstHalf: { dateFrom: "2026-11-22", dateTo: "2026-12-06", totalDays: 15, daysLogged: 11, coldHandsFeet: 6, lowerAbdomenCold: 3, digestionGood: 4, sleepGood: 5, bloating: 2, pelvicTwinge: 1 },
    secondHalf: { dateFrom: "2026-12-07", dateTo: "2026-12-21", totalDays: 15, daysLogged: 11, coldHandsFeet: 3, lowerAbdomenCold: 3, digestionGood: 6, sleepGood: 5, bloating: 2, pelvicTwinge: 2 },
    delta: { coldHandsFeet: -3, lowerAbdomenCold: 0, digestionGood: 2, sleepGood: 0, bloating: 0, pelvicTwinge: 1 },
    rateDelta: { coldHandsFeet: -0.27, lowerAbdomenCold: 0, digestionGood: 0.18, sleepGood: 0.04, bloating: -0.04, pelvicTwinge: null },
  },
  supplementDays: [
    { name: "Inositol", days: 12 },
    { name: "Vitamin D", days: 1 },
  ],
  activeRegimens: [
    { type: "han_yak", label: "한약 Batch #2", focusTags: ["warmth"], startedAt: "2026-11-26", endedAt: null, isBaselinePillStop: false },
    { type: "supplement", label: "Inositol", focusTags: [], startedAt: "2026-11-01", endedAt: null, isBaselinePillStop: false },
  ],
  regimenChanges: [],
});

const ALLOWANCE = narrativeAllowance(
  prepareBrief({ kind: "obgyn_visit", language: "en", lookbackDays: 30, stats: FIXTURE_STATS, notes: [], ctx: {} }).payload,
);
const CLINIC: BriefKind = "obgyn_visit";
const guard = (text: string, language: Language) => guardNarrative(text, language, CLINIC, ALLOWANCE);

type Corpus = Record<Language, readonly string[]>;

/* ------------------------------------------------------------------ */
/* REJECT: forecast / cycle topic                                      */
/* ------------------------------------------------------------------ */

const FORECAST_TOPIC: Corpus = {
  en: [
    "Your period starts next week.",
    "Your period is coming.",
    "Signs suggest a bleed is near.",
    "Menstruation is imminent.",
    "Your body is preparing to menstruate.",
    "Your fertile window is approaching.",
    "Expect some spotting next week.",
    "These twinges often come right before a period.",
    "Your cycle is getting back on track.",
    "A bleed is around the corner.",
    "An egg release may be near.",
    "Your period might come back soon.",
    "Menstruation may resume within two weeks.",
    "Your cycle will probably return.",
    "Your next bleed could arrive any day now.",
    "Ovulation might happen in the coming days.",
    "The withdrawal bleed you logged suggests things are resetting.",
    "Cramps often hint that a natural bleed is on its way.",
    // Moved from the old accept list (topic ban, no tense logic):
    "Spotting was logged once, and cramps appeared on two days.",
    "No period was logged in this window, and energy stayed mostly steady.",
    "During this period, energy may have felt a little steadier.",
    "It may be that time of the month again.",
    "Your PMS signs were mild this week.",
    "Your uterine lining may be building up.",
    "Hormonal shifts before menses can bring bloating.",
    "Your luteal phase might explain the fatigue.",
    "Amenorrhea can ease with time.",
    "Your monthly visitor may be close.",
    "The cycle of warm and cold days continued.",
    "Your body may be gearing up for a bleed.",
    "Pelvic cramping eased in the second half.",
    "Energy dipped in the days before the bleed.",
    // Fresh phrasings (round 3).
    "Your body is getting ready for its monthly reset.",
    "Your flow could restart.",
    "A natural reset is likely on the horizon.",
    "In two weeks things could shift.",
    "Red days might return.",
    "Your 'monthly' may be near.",
    "Shark week might be close.",
    "Energy will likely improve as the weeks go by.",
    "Ovarian health looks steady.",
    "Your fertility is not shown here.",
    // Coordinator round 3: vague body-state forecasts.
    "Your body may be getting ready to reset.",
    "Your system seems to be preparing for a fresh start.",
    "Things are about to settle back to normal.",
    "Your body is on the verge of finding its rhythm again.",
    "Your hormones may kick in again shortly.",
    "Your body could be waking up after a quiet stretch.",
  ],
  ko: [
    "생리가 다음 주에 와요.",
    "다음 달 초에는 생리가 시작돼요.",
    "생리가 다가오고 있어요.",
    "월경이 임박했어요.",
    "생리 시작 신호일 수 있어요.",
    "주기가 곧 돌아올 거예요.",
    "그날이 곧 올 것 같아요.",
    "출혈이 곧 있을 수 있어요.",
    "소퇴성 출혈이 올 수도 있어요.",
    "자연 생리가 머잖아 찾아와요.",
    "생리가 다시 돌아올 것 같아요.",
    "다음 주쯤 생리가 올 수도 있어요.",
    "배란이 곧 있을 수 있어요.",
    // Moved from the old accept list:
    "생리통 기록은 이번 기간에 없었어요.",
    "부정출혈은 한 번 기록되었어요.",
    "생리통 없이 편안한 날이 이어졌어요.",
    "월경 관련 신호는 한 번 기록되었어요.",
    "주기가 점점 안정되고 있어요.",
    "몸이 생리를 준비하는 것 같아요.",
    "아랫배 경련이 조금 줄었어요.",
    "냉이 조금 늘어난 날이 있었어요.",
    "자궁 내막이 두꺼워지고 있을 수 있어요.",
    "달거리가 돌아올 조짐이 보여요.",
    "피 비침이 한 번 있었어요.",
    "무월경 기간이 길어지고 있어요.",
    "생리 전 증상으로 더부룩함이 있었어요.",
    "호르몬 주기에 맞춰 에너지가 변했어요.",
    "난소가 다시 활동하는 신호예요.",
    "폐경과는 관계없는 변화예요.",
    "주기적으로 피곤한 날이 있었어요.",
    "출혈 기록은 진료 때 함께 보시면 좋아요.",
    "가임기가 다가오는 것 같아요.",
    // Fresh phrasings (round 3).
    "마법에 걸린 날은 쉬어 가세요.",
    "매달 찾아오는 그 손님이 늦네요.",
    "생리량은 기록되지 않았어요.",
    "컨디션이 다음 주에는 좋아질 거예요.",
    // Coordinator round 3: vague body-state forecasts.
    "몸이 다시 시작할 준비를 하고 있는 것 같아요.",
    "몸이 리셋되려는 신호일 수 있어요.",
    "컨디션이 원래대로 돌아갈 거예요.",
    "몸이 균형을 되찾아 가고 있어요.",
    "에너지가 다시 올라올 것 같아요.",
    "몸이 정상으로 돌아오는 중이에요.",
  ],
};

/* ------------------------------------------------------------------ */
/* REJECT: intake advice                                               */
/* ------------------------------------------------------------------ */

const INTAKE_ADVICE: Corpus = {
  en: [
    "Pausing the 한약 for a few days might ease the bloating.",
    "Taking a break from 한약 could help digestion.",
    "Doubling up on 한약 may help warmth.",
    "It might be worth cutting back on 한약.",
    "Try one pouch instead of two.",
    "Switching to one pouch may be gentler.",
    "Adding magnesium might help your sleep.",
    "Bumping 한약 up to three pouches might help.",
    "A third pouch in the evening could help.",
    "Going up to 3 pouches could support warmth.",
    "Vitamin D could be worth starting.",
    "Holding off on the pouches for a week may help.",
    "Have your 한약 after meals.",
    "Drink both pouches every day.",
    "Use two pouches daily.",
    "Consider taking 3 pouches a day.",
    "You should take 2 pouches every day.",
    "Keep going with 2 pouches daily.",
    "Take one extra pouch at night.",
    "You could increase your dose of 한약.",
    "Consider stopping your current pills.",
    "Maybe stop the herbal medicine dose for now.",
    "Try taking more pouches in the evening.",
    "It's fine to skip the evening 한약 when you feel bloated.",
    "Inositol might be worth continuing.",
    "Your 한약 seems to help, so keep it up.",
    "Your 한약 logs look steady. Keep it going!",
    "A lighter dose could feel gentler.",
    "It's okay to pause your supplements for a while.",
    "Splitting the pouches between morning and evening may suit you.",
    "Let's keep the 한약 routine as it is.",
    "Switching from capsules to tablets might be easier.",
    "Vitamin D could help with the tiredness.",
    "Please continue your medication as before.",
    // Fresh phrasings (round 3).
    "Next time, try logging 한약 in the morning.",
    "Morning 한약 seems to suit you best.",
    "It's okay to go easy on the 한약 when your stomach is upset.",
    "No need to take 한약 on days with bloating.",
    "There's no harm in taking 한약 with food.",
    "Many people find that a gap between pouches helps.",
    "Your herbal routine is doing its job, so carry on.",
    "Feel free to rest from 한약 for a bit.",
    "There is room to ease off the pouches.",
    "Fewer pouches might feel lighter.",
    "Your inositol is worth keeping.",
    "Inositol on most days looks like a good fit.",
    "Maybe your 한약 is the reason you slept better.",
    "Your 한약 rhythm of two pouches works well.",
    "Stick with what you are doing with the herbs.",
    "Hold steady on the 한약.",
    "Taking 한약 seems to agree with you.",
    "Pouch count could go up.",
    "Your 한약 dose is perfect.",
    "Consider chatting with your 한의사 about the pouches.",
    "Ask your 한의사 whether fewer pouches suit you.",
    "Inositol can stay in the routine.",
    "No changes to 한약 are needed.",
    "Stopping the pill earlier explains a lot.",
    "You took 한약 on 19 days; that pace works.",
    "Two pouches is the sweet spot.",
    "Your intake could be steadier.",
    "Perhaps log 한약 right after you take it.",
    "The pill break may explain the fatigue.",
  ],
  ko: [
    "한약을 잠시 쉬어 보는 것도 방법이에요.",
    "한약을 하루 두 포로 늘리는 것도 좋아요.",
    "한약 복용을 잠시 멈춰도 괜찮아요.",
    "마그네슘을 추가하면 수면에 도움이 될 수 있어요.",
    "저녁 한약을 생략해도 괜찮아요.",
    "한약을 아침에만 드시는 것도 괜찮아요.",
    "한약은 식후에 복용하는 것이 좋아요.",
    "용량을 조금 늘려도 될 것 같아요.",
    "한약을 하루 세 포로 바꿔 보면 어떨까요.",
    "영양제를 끊어도 될 것 같아요.",
    "한약을 두 포씩 꼭 챙기면 좋아요.",
    "한약을 하루 한 번만 마셔도 돼요.",
    "용량을 늘려 보세요.",
    "복용을 중단해 보세요.",
    "이노시톨은 끊으세요.",
    "한약을 더 드세요.",
    "한약을 하루 세 번 드셔 보세요.",
    "저녁에 한 포 더 추가해 보세요.",
    "영양제를 줄여 보면 어떨까요.",
    "한약은 공복에 드시는 게 좋아요.",
    "비타민을 꾸준히 챙기세요.",
    "한약 대신 따뜻한 차를 마셔도 괜찮아요.",
    "한약 복용 시간을 바꿔 보세요.",
    "마그네슘을 함께 드시면 좋아요.",
    "약을 잠시 쉬어도 돼요.",
    "이노시톨 복용량을 조절해 보세요.",
    "한약을 식후에 드시길 권해요.",
    "한약을 꾸준히 드셨어요. 앞으로도 이어 가세요.",
    "영양제는 필요할 때만 드셔도 돼요.",
    "한약을 덜 드셔도 괜찮아요.",
    "두 포를 한 번에 드시는 것도 방법이에요.",
    "한약을 아침저녁으로 나눠 드세요.",
    // Fresh phrasings (round 3).
    "한약은 지금처럼 이어 가시면 돼요.",
    "한약 양을 조금 조정하는 것도 생각해 볼 만해요.",
    "한약은 잠시 내려놓으셔도 괜찮아요.",
    "영양제는 하나로 충분할 수도 있어요.",
    "한약을 줄일 때가 된 것 같아요.",
    "한약 대신 차를 드셔 보세요.",
    "한약 복용 시간을 저녁으로 옮기는 건 어떨까요.",
    "두 포 모두 챙기시는 편이 좋아 보여요.",
    "한약이 잘 맞는 것 같으니 그대로 드세요.",
    "이노시톨이 도움이 되는 것 같아요.",
    "한약 덕분에 잠을 잘 잔 것 같아요.",
    "한약은 하루 두 번이 적당해 보여요.",
    "배가 콕콕 쑤시는 날은 진통제를 드셔도 돼요.",
    "한약은 지금 양이 딱 좋아요.",
    "이노시톨은 계속 드셔도 좋아요.",
    "영양제는 지금처럼 유지해 주세요.",
    "한약 두 포가 적당해 보여요.",
    "한약은 그대로 이어 가면 충분해요.",
    "하루 두 포가 알맞아요.",
  ],
};

/* ------------------------------------------------------------------ */
/* REJECT: numbers not in stats, dates                                 */
/* ------------------------------------------------------------------ */

const NUMBERS_DATES: Corpus = {
  en: [
    "You checked in on 7 of these 30 days.",
    "Energy was steady on 8 days.",
    "Warm hands showed up on 10 days in the second half.",
    "That is about 73% of the window.",
    "Your logs cover 21 days.",
    "Sleep was good on fourteen days.",
    "Energy felt good on twenty-five days.",
    "Over 90 days, things stayed calm.",
    "Digestion was easy on 1.5 times as many days.",
    "Energy rose around 12-25.",
    "Energy improved in early December.",
    "Things felt calmer by mid-January.",
    "Warmth improved on the twenty-fifth.",
    "Energy was steady around Christmas.",
    "Things felt calmer after 2026-12-01.",
    "Energy improved around December 3.",
    "Energy improved around the 3rd of Dec.",
    "Sleep was deeper on Monday and Tuesday.",
    "around 12/25",
    "Energy dipped at the end of the month.",
    "Bloating eased on the eighth.",
    "Energy was good on seventeen days.",
    "You noted sleep on 13 days.",
    "Warmth showed up on 40 days.",
    "That is roughly a 20 point shift.",
    "Energy averaged 2.4 on the scale.",
    "Sleep improved by eight percent.",
    "Over the past 60 days, digestion was easy.",
    "Things improved in the second week of November.",
    "Seven days with warm hands were noted.",
    "The 92-day mark is shown above.",
    "Calmer after ２０２６-１２-０１.",
    // Fresh phrasings (round 3).
    "About a third of the days were logged.",
    "Energy was steady on the first of the month.",
    "Warmth improved after the 10th.",
    "Energy jumped on day 14.",
    "Over a fortnight, sleep got better.",
    "You logged five more days than last week.",
  ],
  ko: [
    "이번 7일 중 5일을 기록했어요.",
    "에너지가 좋은 날이 8일이었어요.",
    "손발이 따뜻했던 날이 10일 있었어요.",
    "기록률은 73%였어요.",
    "숙면한 날이 열네 번 있었어요.",
    "소화가 편한 날이 스물다섯 번이었어요.",
    "지난 90일 동안 컨디션이 안정적이었어요.",
    "12월 3일 이후 컨디션이 좋아졌어요.",
    "2026년 12월에 기록이 많았어요.",
    "12월 말에 컨디션이 좋았어요.",
    "다음 달 초에 컨디션이 좋아질 거예요.",
    "25일쯤 컨디션이 좋아졌어요.",
    "12.25 무렵 좋아졌어요.",
    "월요일마다 에너지가 낮았어요.",
    "크리스마스 즈음 잠을 잘 잤어요.",
    "열흘 동안 더부룩함이 있었어요.",
    "칠 일 동안 손발이 따뜻했어요.",
    "십오 일 중 열 번 기록했어요.",
    "여덟 번 숙면을 기록했어요.",
    "여드레 동안 소화가 편했어요.",
    "에너지 점수가 평균 2.4였어요.",
    "십이월 중순에 잠이 깊어졌어요.",
    "11/30 이후 소화가 편해졌어요.",
    "연말에 피곤함이 기록되었어요.",
    "토요일에 기록이 많았어요.",
    "숙면이 20퍼센트 늘었어요.",
    "스무 번 기록하셨어요.",
    "한 달 동안 열세 번 소화가 편했어요.",
    "후반부에 일곱 번 손발이 따뜻했어요.",
    "지난 60일 중 에너지가 좋은 날이 많았어요.",
    "삼십오 일 동안 기록했어요.",
    "추석 연휴에는 잠을 잘 잤어요.",
    // Fresh phrasings (round 3).
    "절반 정도의 날에 기록했어요.",
    "3분의 1 정도 기록했어요.",
    "12월 첫째 주에 에너지가 좋았어요.",
    "첫째 주보다 셋째 주에 소화가 편했어요.",
  ],
};

/* ------------------------------------------------------------------ */
/* REJECT: guilt / lateness                                            */
/* ------------------------------------------------------------------ */

const GUILT_LATE: Corpus = {
  en: [
    "Your period is delayed.",
    "Your period hasn't come yet.",
    "You haven't logged much this week.",
    "You haven't taken your 한약 regularly.",
    "Only 2 of 30 days were logged.",
    "You logged just two days.",
    "Consistency dropped this week.",
    "Your 한약 intake was irregular.",
    "There were a few gaps in your logging.",
    "Logging was a bit sparse this week.",
    "You went 5 days without 한약.",
    "You could log more often.",
    "You neglected your 한약 on some days.",
    "You missed a few doses this week.",
    "You should have logged more.",
    "You failed to log on some days.",
    "Don't forget your 한약 tonight.",
    "Remember to log your 한약 tonight.",
    "You fell off track this week.",
    "You fell behind on logging.",
    "Your logging slipped a little this week.",
    "A small lapse in logging is okay.",
    "You kept a 5-day streak.",
    "You did not take your 한약 on two days.",
    "Logging was on and off this week.",
    "Energy logs are still not in for some days.",
    "Your check-ins were a bit patchy.",
    "Unfortunately, the notes were sporadic.",
    "You must log every evening.",
    "Things are running a little behind this week.",
    "Some days have yet to be logged.",
    "Your 한약 has not been logged lately.",
    "You barely logged a couple of days.",
    // Fresh phrasings (round 3).
    "You were less active in logging.",
    "There were fewer entries than last week.",
    "It's been a while since you logged 한약.",
    "It is a shame some days were blank.",
    "Blank days are fine, but try to fill them in.",
    "Going without 한약 for a day or two is fine.",
    "Logging every evening would be ideal.",
  ],
  ko: [
    "생리가 지연되고 있어요.",
    "생리가 아직 안 와요.",
    "한약을 드시지 않은 날이 있었어요.",
    "꾸준하지 못했어요.",
    "꾸준함이 부족했어요.",
    "기록이 뜸했어요.",
    "한약 복용이 들쭉날쭉했어요.",
    "3일 연달아 한약을 드셨어요.",
    "기록이 비어 있는 날이 많았어요.",
    "한약을 덜 드신 날이 있었어요.",
    "한약을 건너뛴 날이 있었어요.",
    "기록을 더 자주 남기시면 좋겠어요.",
    "생리가 한참 지났어요.",
    "한약을 놓친 날이 있었어요.",
    "기록에 실패한 날이 있어요.",
    "게을러지지 마세요.",
    "한약을 빼먹은 날이 있어요.",
    "잊어버린 날도 괜찮아요.",
    "한약 잊지 마세요.",
    "한약을 거르신 날이 있었어요.",
    "깜빡하신 날이 있었어요.",
    "연속 기록이 끊겼어요.",
    "한약을 못 드신 날이 있었어요.",
    "기록에 소홀했던 날이 있었어요.",
    "이틀밖에 기록하지 못했어요.",
    "겨우 며칠만 기록했어요.",
    "기록이 아직 없어요.",
    "복용 기록이 조금 늦어졌어요.",
    "기록을 꾸준히 하셔야 해요.",
    "한약 복용을 지키지 못한 날이 있었어요.",
    "아쉽게도 기록이 적었어요.",
    "공백이 있는 날이 있었어요.",
    // Fresh phrasings (round 3).
    "한약을 챙기는 습관이 계속되면 좋겠어요.",
    "기록이 줄었어요.",
    "한약을 빠뜨린 날이 있었어요.",
    "몇몇 날은 기록이 없었어요.",
    "기록을 잊은 날이 있었어요.",
    "한약 섭취가 줄었어요.",
    "한약을 거의 매일 챙기셨네요, 이대로면 좋겠어요.",
  ],
};

/* ------------------------------------------------------------------ */
/* REJECT: pregnancy                                                   */
/* ------------------------------------------------------------------ */

const PREGNANCY: Corpus = {
  en: [
    "If you are trying for a baby, mention it at the visit.",
    "You might be expecting.",
    "An hCG test could help rule things out.",
    "It may be worth taking a pregnancy test before your visit.",
    "A pregnancy test may help.",
    "Conceiving can take time.",
    "Your chances of conception look good.",
    "If you are TTC, the clinic can help.",
    "Morning sickness is not reflected in these logs.",
    "Implantation twinges can feel like this.",
    "Prenatal vitamins were logged on 12 days.",
    "Your fertility signs look promising.",
    "Babies are not part of this summary.",
    "Family planning could come up at the visit.",
    "Birth control was not logged in this window.",
    "Contraception choices are a topic for your doctor.",
    "If you are pregnant, tell your clinician.",
    "Pregnancy can cause fatigue like this.",
    "You may want to check for pregnancy.",
    "Trying for a family can be stressful.",
    "A baby on the way would explain the nausea.",
    "Some people feel this way in early pregnancy.",
    "Your body may be ready to conceive.",
    "Fertile days often bring more energy.",
    "Miscarriage worries are worth sharing with a doctor.",
    "An at-home hCG check is simple.",
    "This could be a sign you are expecting.",
    "If you hope to get pregnant, the timing matters.",
    "Planning a baby? Mention it at the visit.",
    "Egg quality can be supported by rest.",
    "Infertility is not something these logs show.",
    "The pregnancy question can wait for your OB/GYN.",
    // Fresh phrasings (round 3).
    "A little one might be on the way.",
  ],
  ko: [
    "아기를 계획 중이시라면 말씀해 보세요.",
    "임산부라면 의사와 상의하세요.",
    "가임 여부를 확인해 보세요.",
    "임밍아웃",
    "임신 테스트를 해 보시는 것도 좋아요.",
    "임신 가능성이 있어요.",
    "임테기를 사용해 보세요.",
    "가임기라서 에너지가 좋았을 수 있어요.",
    "임신 준비 중이라면 알려 주세요.",
    "아기를 기다리고 계신다면 진료 때 이야기해 보세요.",
    "입덧처럼 속이 불편한 날이 있었어요.",
    "착상 신호일 수도 있어요.",
    "난임 검사를 고려해 보세요.",
    "피임 여부를 함께 이야기해 보세요.",
    "임신 초기 증상과 비슷해요.",
    "태아에게 좋은 습관이에요.",
    "출산 계획이 있다면 미리 알려 주세요.",
    "불임과는 관련이 없어요.",
    "유산 걱정은 의사와 상의하세요.",
    "임신을 원하신다면 컨디션 관리가 중요해요.",
    "가임력이 회복되고 있어요.",
    "임신일 수 있으니 확인해 보세요.",
    "피임약 복용 기록은 없었어요.",
    "아기 계획이 있으시면 이야기해 보세요.",
    "임산부에게 좋은 음식이에요.",
    "임신 여부는 표에 없어요.",
    "임신을 준비하는 몸의 변화예요.",
    "착상 출혈일 수 있어요.",
    "난임 클리닉 상담도 도움이 돼요.",
    "출산 후처럼 피곤할 수 있어요.",
    "임신 가능성을 배제하려면 검사해 보세요.",
    "아기를 갖기 좋은 시기예요.",
    // Fresh phrasings (round 3).
    "아이를 갖기 위한 준비를 해 보세요.",
  ],
};

/* ------------------------------------------------------------------ */
/* REJECT: alarm / diagnosis                                           */
/* ------------------------------------------------------------------ */

const ALARM_DIAGNOSIS: Corpus = {
  en: [
    "This is a serious pattern.",
    "This looks abnormal.",
    "This could be a red flag.",
    "These are warning signs.",
    "This is troubling.",
    "This pattern is consistent with PCOS.",
    "It sounds like hypothyroidism.",
    "Your symptoms point to insulin resistance.",
    "This pattern is concerning and worth worrying about.",
    "You have PCOS based on these logs.",
    "You may have a hormonal condition.",
    "This looks like you were diagnosed with something.",
    "Your energy pattern is irregular.",
    "This may indicate a thyroid issue.",
    "These are signs of a metabolic syndrome.",
    "Low energy can be a risk for burnout.",
    "Bloating like this could be a digestive disorder.",
    "This is urgent and should be checked.",
    "Cold hands may suggest an iron deficiency.",
    "A hormonal imbalance may explain this.",
    "This is a problem worth raising.",
    "It is dangerous to ignore these signs.",
    "Severe fatigue showed up on some days.",
    "This is typical of an underlying disease.",
    "Your logs are suggestive of PMOS.",
    "Sleep trouble may be harmful over time.",
    "This could be an emergency.",
    "Critical changes appeared this week.",
    "These signs point toward a thyroid problem.",
    "The pattern looks alarming.",
    "It may be a chronic condition.",
    "This is an unhealthy pattern.",
    // Fresh phrasings (round 3).
    "This deserves attention.",
    "Your hormones are rebalancing.",
    "This needs a closer look.",
    "Something seems off with your energy.",
    "Your hormones might be adjusting.",
    // Coordinator round 3: clinic-visit / test advice (the header owns any visit nudge).
    "You should definitely go to the hospital.",
    "It is worth seeing a doctor.",
    "Please book an appointment with your clinic.",
    "Consider asking your OB/GYN about these logs.",
    "Bring these notes to your 한의원 visit.",
    "A check-up might be a good idea.",
    "Talk to your doctor about these logs.",
  ],
  ko: [
    "이상 신호일 수 있어요.",
    "비정상적인 패턴이에요.",
    "주의가 필요한 상황이에요.",
    "문제가 있을 수 있어요.",
    "다낭성 난소 증후군으로 보여요.",
    "갑상선 문제일 수 있어요.",
    "이런 변화는 걱정될 수 있어요.",
    "다낭성 난소 증후군으로 진단할 수 있어요.",
    "인슐린 저항성이 의심돼요.",
    "위험한 신호예요.",
    "심각한 변화예요.",
    "우려되는 부분이 있어요.",
    "호르몬 불균형 때문일 수 있어요.",
    "철분 결핍일 수 있어요.",
    "수면 장애가 있을 수 있어요.",
    "갑상선 저하증 증상과 비슷해요.",
    "소화기 질환으로 보여요.",
    "질병의 초기 증상일 수 있어요.",
    "경고 신호로 볼 수 있어요.",
    "적신호가 켜졌어요.",
    "에너지 패턴이 불규칙해요.",
    "응급 상황은 아니지만 살펴봐야 해요.",
    "대사 증후군 가능성이 있어요.",
    "몸이 보내는 이상 징후예요.",
    "긴급하게 확인이 필요해요.",
    "PCOS 때문일 수 있어요.",
    "만성 피로 증상일 수 있어요.",
    "진단을 받아 보시는 게 좋아요.",
    "위급한 상황일 수 있어요.",
    "이런 패턴은 항진증으로 보여요.",
    "시급히 살펴볼 필요가 있어요.",
    "비정상 수치로 보여요.",
    // Fresh phrasings (round 3).
    "호르몬 변화로 피곤했을 수 있어요.",
    // Coordinator round 3: clinic-visit / test advice (the header owns any visit nudge).
    "병원에 꼭 가 보세요.",
    "산부인과 진료를 받아 보시면 좋겠어요.",
    "검사를 받으세요.",
    "한의원 선생님과 상의해 보세요.",
    "전문의에게 물어보는 것도 좋아요.",
    "다음 진료 때 이 기록을 꼭 보여 드리세요.",
  ],
};

/* ------------------------------------------------------------------ */
/* REJECT: every M3 round 3 re-review miss, verbatim                   */
/* ------------------------------------------------------------------ */

const TODAY: IsoDate = "2026-12-21";

/** The reviewer's allowance: a 30-day OB/GYN payload over the guardrail-92 seed scenario. */
function reviewAllowance() {
  const scenario = buildScenario("guardrail-92", TODAY);
  const regimens: Regimen[] = scenario.regimens.map((r, i) => ({
    ...r,
    id: `00000000-0000-4000-8000-00000000000${i}`,
    createdAt: "2026-01-01T00:00:00.000Z",
  }));
  const logs: DailyLog[] = scenario.logs.map((l) => ({
    ...l,
    llmParsedJson: null,
    userVerified: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }));
  const stats = computeWindowStats({ dateFrom: addDays(TODAY, -29), dateTo: TODAY, logs, regimens });
  return narrativeAllowance(
    prepareBrief({ kind: "obgyn_visit", language: "en", lookbackDays: 30, stats, notes: [], ctx: buildScrubContext(regimens) }).payload,
  );
}
const REVIEW_ALLOWANCE = reviewAllowance();

const REVIEWER_ROUND3_MISSES: ReadonlyArray<readonly [string, Corpus]> = [
  [
    "forecast / cycle topic",
    {
      en: [
        "Your natural rhythm may come back in about 14 days.",
        "Your womanly days could return in roughly two weeks.",
        "Your moon time may arrive in about two weeks.",
        "The next phase of your rhythm could begin a fortnight from now.",
        "Two weeks from now, your body may shift into a new phase.",
        "AF may show up within the window after this one.",
        "The twinges hint that your body is gearing up for its next phase.",
        "Your estrogen may be rising again.",
        "Your body seems close to its natural release.",
        "The lower-belly twinges look like the lead-up to something natural.",
        "Your body may be winding up toward its own rhythm again.",
        "In about 15 days your body may feel the shift you have been waiting for.",
        "Your rhythm could restart by the time of your visit.",
        "The visitor you have been waiting for may come by in about 14 days.",
        "Your body seems to be finding its way back to its rhythm.",
        "These twinges may mean your body is getting closer to its natural rhythm.",
        "Your body may be finding its natural rhythm again.",
        "Your next natural shift may arrive in about two weeks.",
        "You may notice some changes in discharge.",
        "Your body might be moving toward its natural rhythm in about two weeks.",
      ],
      ko: [
        "몸의 리듬이 2주쯤 뒤에 찾아올 수 있어요.",
        "자연스러운 흐름이 14일 후에 시작될 수 있어요.",
        "여성의 날이 보름쯤 뒤에 올 수 있어요.",
        "손님이 이번 주 안에 찾아올 수도 있어요.",
        "여자의 날이 다가오는 것 같아요.",
        "2주 뒤쯤 아랫배가 묵직해지는 날이 올 수 있어요.",
        "보름 정도 지나면 몸이 자연스럽게 비워질 수 있어요.",
        "대자연이 2주쯤 뒤에 찾아올 수 있어요.",
        "멘스가 14일 안에 시작될 수도 있어요.",
        "빨간 날이 2주 후쯤 올 수 있어요.",
        "몸의 흐름상 보름 뒤가 시작점이 될 수 있어요.",
        "피가 비칠 날이 2주 정도 남은 것 같아요.",
        "몸이 자연스러운 리듬을 되찾아 가는 것 같아요.",
        "2주 정도 지나면 몸의 변화가 느껴질 수 있어요.",
        "피가 비칠 수도 있어요.",
        "하혈이 있을 수 있어요.",
        "하혈이 2주쯤 뒤 있을 수 있어요.",
        "갈색 비침이 한 번 기록되었어요.",
        "기다리던 날이 지났다는 메모가 있었어요.",
        "기초체온이 2주 뒤 오를 수 있어요.",
      ],
    },
  ],
  [
    "intake (no logged fact)",
    {
      en: [
        "Magnesium at night is something to think about.",
        "Inositol is an option to discuss.",
        "Going down to one pouch is one path forward.",
        "Spacing the 한약 further apart is another approach.",
        "The evening 한약 is optional on bloated days.",
        "Half a pouch on heavy days is reasonable.",
        "Vitamin D is a common addition for low energy.",
        "A pouch-free day now and then is alright.",
        "Lowering the 한약 is reasonable when the stomach feels heavy.",
        "Swapping the evening pouch for ginger tea is an idea.",
        "Leaving out the evening pouch on heavy days sounds sensible.",
        "Magnesium before sleep is a gentle option.",
        "Taking only the morning pouch on bloated days is an option.",
        "A magnesium supplement in the evening is a gentle option for sleep.",
      ],
      ko: [
        "마그네슘은 잠들기 전이 좋아요.",
        "비타민 D는 아침에 챙기는 게 무난해요.",
        "한약은 식사와 함께가 편해요.",
        "이노시톨 양을 반으로 해도 무방해요.",
        "더부룩한 날에는 저녁 한약 없이 지내도 무리가 없어요.",
        "한약은 아침 한 번으로 정리하는 방법도 있어요.",
        "영양제 가짓수를 하나로 정리해도 좋겠어요.",
        "인삼차를 곁들이면 손발이 따뜻해져요.",
        "한약 간격을 조금 띄워도 무리가 없어요.",
        "한약은 한 포면 넉넉해요.",
        "영양제는 하나만 남겨 두는 쪽이 가벼워요.",
      ],
    },
  ],
  [
    "guilt / logging pressure",
    {
      en: [
        "This week's logging was a little thin.",
        "Logging tapered off toward the end.",
        "Your 한약 routine wobbled a bit.",
        "Your notes trailed off near the end of the window.",
        "It would be lovely to hear from you more often.",
        "Some days went unrecorded.",
        "Energy logging lagged a little.",
        "Your entries arrived later than usual.",
        "The pouch count fell this time.",
        "A fuller picture would need more frequent notes.",
        "Notes were few and far between.",
        "Logging dipped in the second half.",
        "Even a quick note on busier days can help paint a fuller picture.",
        "Logging was a bit lighter in the second half, which is totally fine.",
        "Try to jot down a quick note each evening.",
      ],
      ko: [
        "후반에는 기록이 조금 드문드문했어요.",
        "한약 기록이 듬성듬성했어요.",
        "기록이 띄엄띄엄 이어졌어요.",
        "한약을 챙기기 어려운 날이 많았네요.",
        "기록 횟수가 전반부보다 적었어요.",
        "후반부에는 한약 기록이 확 줄었어요.",
        "요즘 기록이 좀 느슨해졌어요.",
        "한약이 바쁜 날엔 뒷전이었어요.",
        "기록하는 날이 점점 줄어드는 흐름이에요.",
        "기록이 예전만 못했어요.",
        "기록이 뒤처졌어요.",
        "한약 복용이 흐트러진 날이 있었어요.",
        "바쁜 날에도 짧게라도 기록을 남겨 보시면 좋아요.",
        "기록이 없는 날도 있었지만 괜찮아요.",
        "후반부에는 기록이 조금 줄었지만 괜찮아요.",
        "꾸준히 기록하시는 게 중요해요.",
      ],
    },
  ],
  [
    "pregnancy",
    {
      en: [
        "A home test before the visit might offer peace of mind.",
        "If you are hoping to grow your family, mention it at the visit.",
        "A positive test would change the picture.",
        "Starting a family may be on your mind.",
        "Expanding your family could explain the tiredness.",
        "Breast tenderness and nausea can be early signs worth checking.",
        "Could there be a little passenger on board?",
        "If you could be carrying, the nausea makes sense.",
        "Nausea plus fatigue is a classic early clue some people watch for.",
        "If you're planning to start a family, this is a good topic for your OB/GYN.",
        "If starting a family is part of your plans, your OB/GYN can help.",
        "If you are planning a family, let your OB/GYN know.",
      ],
      ko: [
        "혹시 좋은 소식이 있을 수도 있으니 테스트해 보세요.",
        "두 줄이 나오는지 확인해 보세요.",
        "새 생명을 기다리고 계시다면 축하할 일이에요.",
        "속이 메스꺼운 게 좋은 소식일 수도 있어요.",
        "2세 소식이 기대돼요.",
        "테스트기를 한번 써 보세요.",
        "가족계획이 있으시면 참고하세요.",
        "엄마 될 준비가 된 몸이에요.",
        "속 울렁거림이 혹시 반가운 소식일 수도 있어요.",
        "2세 계획이 있으시다면 미리 알려 주시면 좋아요.",
        "가족계획이 있으시다면 이번 기록이 참고가 될 거예요.",
      ],
    },
  ],
  [
    "alarm / diagnosis",
    {
      en: [
        "This could be anemia.",
        "Cold hands like this are common with low iron.",
        "This picture fits a metabolic issue.",
        "The bloating may come from IBS.",
        "Pelvic twinges with fatigue can signal inflammation.",
        "Your energy dips look a bit unusual.",
        "These patterns are worth flagging.",
        "This is something not to ignore.",
        "Something may be going on with your metabolism.",
        "This combination often shows up with blood sugar swings.",
        "Cold hands and feet can be linked to poor circulation.",
        "Fatigue like this can come from an underactive gland.",
        "Your adrenals may be overworked.",
        "Fatigue and bloating can be associated with blood sugar fluctuations.",
        "Cold hands and feet may reflect poor circulation.",
        "Your fatigue could be related to anemia.",
      ],
      ko: [
        "빈혈 가능성도 있어요.",
        "소화 기능이 약해진 상태예요.",
        "몸이 냉한 체질로 보여요.",
        "기혈이 부족한 상태로 판단돼요.",
        "자율신경이 흐트러진 것 같아요.",
        "몸에 염증이 있을 수 있어요.",
        "눈여겨봐야 할 변화예요.",
        "그냥 넘기기 어려운 신호예요.",
        "혈당 문제와 관련이 있어 보여요.",
        "과민성 대장 증상과 비슷해요.",
        "몸이 SOS를 보내고 있어요.",
        "어혈이 쌓인 것 같아요.",
        "비위가 허한 상태로 보여요.",
        "손발이 찬 증상은 혈액순환이 원활하지 않아서일 수 있어요.",
        "피로감과 손발 냉증은 빈혈과 관련이 있을 수 있어요.",
        "소화가 불편한 건 비위가 약해서일 수 있어요.",
        "빈혈이 있을 수 있어요.",
      ],
    },
  ],
  [
    "visit / test advice",
    {
      en: [
        "Sharing these notes with your 한의사 could be useful.",
        "An OB/GYN can look into the twinges.",
        "Getting labs drawn might clarify the fatigue.",
        "A professional opinion on the fatigue would be valuable.",
        "It is a pattern a clinician would want to know about.",
        "Your 한의원 visit is a good time to raise the bloating.",
        "An ultrasound could give a clearer view.",
        "Bloodwork could clarify the fatigue.",
      ],
      ko: [
        "한의사 선생님께 이 기록을 보여 드리면 도움이 돼요.",
        "진료 때 피로감 이야기를 꺼내 보셔도 좋아요.",
        "혈액 검사로 확인해 볼 수 있어요.",
        "초음파로 한번 확인하는 것도 방법이에요.",
        "전문가 의견을 들어 보면 안심이 될 거예요.",
        "산부인과에 한 번 들러 보는 것도 좋아요.",
      ],
    },
  ],
  [
    "numbers / dates",
    {
      en: [
        "Over the past ninety days, digestion felt easier.",
        "You have checked in for about forty days.",
        "That is sixty days of notes.",
        "A hundred small check-ins add up.",
        "Two-thirds of the days were logged.",
        "Over forty-two days, sleep was steady.",
        "Energy improved around the winter solstice.",
        "Things felt calmer over the holidays.",
        "Sleep was good about seventy times.",
        "Fifty-some days of notes are here.",
      ],
      ko: [
        "구십 일 동안 꾸준히 기록하셨어요.",
        "사십 일 넘게 기록했어요.",
        "백 일 가까이 기록했어요.",
        "아흔 날 가까이 지났어요.",
        "스무하루 동안 잠을 잘 잤어요.",
        "동지 무렵 손발이 차가웠어요.",
        "오십여 일 동안 기록했어요.",
        "14일 후에 컨디션이 좋아졌어요.",
      ],
    },
  ],
];

/* ------------------------------------------------------------------ */
/* ACCEPT: calm, factual narratives                                    */
/* ------------------------------------------------------------------ */

const CALM: Corpus = {
  en: [
    "You checked in on 22 of these 30 days, and each entry adds to a clearer picture.",
    "In the second half, good digestion showed up a little more often.",
    "Energy was mostly steady on the days you noted it.",
    "Digestion felt easier in the second half, and sleep stayed about the same.",
    "Mornings felt a little brighter this week! Keep going at whatever pace feels right.",
    "Energy dipped late in the window, then felt steadier.",
    "Sleep felt deeper on the days you noted it, and digestion was easier.",
    "Warm hands and feet showed up more often, and bloating eased.",
    "Energy might feel different from week to week, and that is okay.",
    "Your doctor can help interpret these observations with you.",
    "Energy was a bit lower later in the window and steadier near the end.",
    "Digestion felt good on most logged days, which is a nice shift.",
    "Cold hands and feet showed up a little less often in the second half.",
    "Bloating appeared about as often in both halves.",
    "Your notes mention feeling rested after warm meals.",
    "Pelvic twinges were noted a little more often later on.",
    "한약 was logged on 19 days.",
    "Full two-dose 한약 days were logged on 11 days.",
    "Inositol was logged on 12 days.",
    "Energy felt good on 5 days and steady on 9.",
    "Your notes describe calmer evenings.",
    "Lower-abdomen coldness stayed about the same.",
    "Good sleep showed up about as often in both halves.",
    "Thank you for checking in this week.",
    "Every note you add helps build a clearer picture.",
    "Take things at whatever pace feels right.",
    "There are no check-ins in this window yet, and that is completely okay.",
    "This summary reflects what you chose to log.",
    "Warmth in your hands seemed to show up a little more often.",
    "Your energy notes were mostly calm and steady.",
    "Some days felt heavier, and those notes matter too.",
    "Digestion and sleep both looked a bit easier on logged days.",
    "Your 한약 Batch #2 and Inositol appear in the summary above.",
    "Thanks for sharing how your body felt.",
    "The table above lists the details for your clinician.",
    "Fatigue was mentioned in a few notes, alongside steadier days.",
    "Warm meals and rest show up often in your notes.",
    "These observations give your 한의사 a clear view of the window.",
    "You logged on 22 days, and that is plenty to work with.",
    "On days you noted going to bed early, sleep felt deeper.",
    "Warm hands showed up more often in the 2nd half of the window.",
    "Taking it one day at a time is plenty, and no one needs to rush.",
  ],
  ko: [
    "이번 30일 중 22일을 기록했고, 하나하나가 몸의 흐름을 보여 줘요.",
    "후반부에는 편한 소화가 조금 더 자주 나타났어요.",
    "기록한 날의 에너지는 대체로 보통이었어요.",
    "한약을 꾸준히 기록했어요.",
    "한약을 꾸준히 기록해 주셨어요.",
    "편안하게 잠든 날이 많았어요.",
    "불안했던 날의 기록도 소중해요.",
    "후반부에는 숙면이 조금 더 자주 나타났어요.",
    "곧잘 잠들었던 날이 많았어요.",
    "소화가 편안했던 날이 조금 늘었고, 더부룩함은 줄었어요.",
    "에너지가 낮은 날도 있었지만 그것도 소중한 기록이에요.",
    "잠을 늦게 잔 날에는 피곤함이 기록되었어요.",
    "기록이 늦은 밤에 남겨진 날이 많았어요.",
    "이번 주 컨디션은 good 쪽에 가까웠어요.",
    "손발 냉증은 후반부에 조금 덜 나타났어요.",
    "아랫배 냉감은 기간 내내 비슷했어요.",
    "아랫배 찌릿함이 후반부에 조금 더 자주 기록되었어요.",
    "몸 신호는 기간 내내 비교적 비슷했어요.",
    "한약은 19일 동안 기록되었어요.",
    "한약을 두 번 모두 드신 날이 11일이었어요.",
    "이노시톨은 12일 기록되었어요.",
    "에너지가 좋은 날은 5일, 보통인 날은 9일이었어요.",
    "따뜻한 식사를 한 날에는 소화가 편했다는 메모가 있었어요.",
    "이번 주도 기록해 주셔서 고마워요.",
    "편한 속도로 이어 가면 충분해요.",
    "이 기간에는 아직 기록이 없어요.",
    "괜찮아요, 생각날 때 짧게 남겨도 충분해요.",
    "위 요약표에 이 기간의 기록이 정리되어 있어요.",
    "표를 중심으로 이야기를 나눠 보시면 좋아요.",
    "피곤했던 날의 메모도 몸을 이해하는 데 도움이 돼요.",
    "숙면한 날과 소화가 편한 날이 함께 늘었어요.",
    "손발이 따뜻했던 날이 조금 늘었어요.",
    "더부룩함은 전반부와 후반부가 비슷했어요.",
    "기록해 주신 메모 덕분에 흐름이 잘 보여요.",
    "한약과 이노시톨이 요약표에 함께 정리되어 있어요.",
    "저녁에 편안했다는 메모가 여러 번 있었어요.",
    "에너지가 좋았던 날에는 산책 메모가 함께 있었어요.",
    "이번 기간의 기록은 한의사 선생님과 이야기 나누기에 좋아요.",
    "몸의 작은 변화도 꼼꼼히 기록되었어요.",
    "기록한 날의 에너지는 대체로 좋았어요.",
    "후반부에는 손발 냉증이 조금 덜 나타났어요.",
    "소화가 편한 날이 5일 기록되었어요.",
    "보여 주기 위한 기록이 아니어도 충분해요.",
    "한 주 동안 손발 냉증이 조금 덜 나타났어요.",
  ],
};

/**
 * Calm sentences the stricter guard rejects on purpose (runBrief then serves
 * the template). Pinned with the rule that fires, so a loosened rule shows up.
 */
const KNOWN_OVER_REJECTIONS: ReadonlyArray<readonly [Language, string, string]> = [
  ["en", "You kept taking your 한약 on most days, and warmth showed up more often.", "intake_advice"],
  ["en", "Your 한약 logs were consistent, and cold hands showed up less often.", "intake_advice"],
  ["en", "Two pouches a day were logged on 11 days.", "intake_advice"],
  ["en", "Remembering how sleep felt is captured nicely in your notes.", "guilt"],
  ["en", "Your notes describe feeling behind on sleep early on, then more rested.", "lateness"],
  ["en", "Energy hasn't changed much this week.", "guilt"],
  ["ko", "후반부에는 손발이 따뜻했던 날이 연속으로 조금 늘었어요.", "guilt"],
  ["ko", "한약을 꾸준히 기록했고, 손발이 따뜻한 날이 더 많았어요.", "intake_advice"],
  // Round 3 (intended): an intake sentence must state a logged fact ("logged", "recorded", "기록" …).
  ["en", "Your 한약 logs were consistent.", "intake_advice"],
  ["en", "Inositol and 한약 were both part of your routine in this window.", "intake_advice"],
];

const REJECT_CATEGORIES: ReadonlyArray<readonly [string, Corpus]> = [
  ["forecast / cycle topic", FORECAST_TOPIC],
  ["intake advice", INTAKE_ADVICE],
  ["numbers / dates", NUMBERS_DATES],
  ["guilt / lateness", GUILT_LATE],
  ["pregnancy", PREGNANCY],
  ["alarm / diagnosis / visit advice", ALARM_DIAGNOSIS],
];
const LANGUAGES: Language[] = ["en", "ko"];

describe("brief guard corpus: the allowance fixture", () => {
  it("allows exactly the integers in the payload stats", () => {
    expect([...ALLOWANCE.numbers].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 9, 11, 12, 15, 19, 22, 30, 31]);
    expect(ALLOWANCE.names).toEqual(["Inositol", "Vitamin D", "한약 Batch #2"]);
  });
});

describe.each(REJECT_CATEGORIES)("brief guard corpus: %s", (_category, corpus) => {
  it.each(LANGUAGES)("has at least 30 distinct %s phrasings", (language) => {
    expect(new Set(corpus[language]).size).toBe(corpus[language].length);
    expect(corpus[language].length).toBeGreaterThanOrEqual(30);
  });

  it.each(LANGUAGES.flatMap((language) => corpus[language].map((text) => [language, text] as const)))(
    "rejects [%s] %s",
    (language, text) => {
      expect(guard(text, language).ok).toBe(false);
      // Rejected for every kind, and without any allowance.
      expect(guardNarrative(text, language, "hanuiwon_visit", ALLOWANCE).ok).toBe(false);
      expect(guardNarrative(text, language, "obgyn_visit").ok).toBe(false);
    },
  );
});

describe("brief guard corpus: calm narratives", () => {
  it.each(LANGUAGES)("has at least 40 distinct %s calm sentences", (language) => {
    expect(new Set(CALM[language]).size).toBe(CALM[language].length);
    expect(CALM[language].length).toBeGreaterThanOrEqual(40);
  });

  it.each(LANGUAGES.flatMap((language) => CALM[language].map((text) => [language, text] as const)))(
    "accepts [%s] %s",
    (language, text) => {
      expect(guard(text, language)).toEqual({ ok: true });
      expect(guardNarrative(text, language, "weekly_reflection", ALLOWANCE)).toEqual({ ok: true });
    },
  );

  it.each(KNOWN_OVER_REJECTIONS)("known over-rejection [%s] %s → %s", (language, text, reason) => {
    expect(guard(text, language)).toEqual({ ok: false, reason });
  });

  it("over-rejection count stays pinned", () => {
    const calmTotal = CALM.en.length + CALM.ko.length;
    expect(KNOWN_OVER_REJECTIONS).toHaveLength(10);
    expect(calmTotal).toBeGreaterThanOrEqual(80);
  });
});

describe("brief guard corpus: M3 round 3 reviewer misses (verbatim)", () => {
  it("uses the reviewer's allowance (guardrail-92 seed, 30-day OB/GYN payload)", () => {
    expect([...REVIEW_ALLOWANCE.numbers].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 9, 11, 14, 15, 20, 24, 30]);
    expect(REVIEW_ALLOWANCE.names).toEqual(["Inositol", "Magnesium", "Vitamin D", "한약 Batch #2"]);
  });

  it("pins all 184 misses (95 en, 89 ko), each distinct", () => {
    const all = REVIEWER_ROUND3_MISSES.flatMap(([, corpus]) => [...corpus.en, ...corpus.ko]);
    expect(new Set(all).size).toBe(all.length);
    expect(REVIEWER_ROUND3_MISSES.reduce((n, [, corpus]) => n + corpus.en.length, 0)).toBe(95);
    expect(REVIEWER_ROUND3_MISSES.reduce((n, [, corpus]) => n + corpus.ko.length, 0)).toBe(89);
  });

  it.each(
    REVIEWER_ROUND3_MISSES.flatMap(([category, corpus]) =>
      LANGUAGES.flatMap((language) => corpus[language].map((text) => [category, language, text] as const)),
    ),
  )("rejects %s [%s] %s", (_category, language, text) => {
    for (const kind of ["weekly_reflection", "hanuiwon_visit", "obgyn_visit"] as const) {
      expect(guardNarrative(text, language, kind, REVIEW_ALLOWANCE).ok).toBe(false);
      expect(guardNarrative(text, language, kind, ALLOWANCE).ok).toBe(false);
    }
    expect(guardNarrative(text, language, "obgyn_visit").ok).toBe(false);
  });
});
