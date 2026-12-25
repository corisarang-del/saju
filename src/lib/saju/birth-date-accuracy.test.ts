import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateAdvancedSajuContext } from "./advanced-analysis";
import { analyzeSaju, extractSajuSummary, hasLeapMonth } from "./calculator";
import { buildSajuAnalysisPrompt } from "./prompts";

const supabase = vi.hoisted(() => ({ saved: [] as Record<string, unknown>[] }));
vi.mock("@/utils/supabase/server", () => ({
  createClient: async () => {
    const query: Record<string, unknown> = {};
    for (const method of ["delete", "eq", "select"]) query[method] = () => query;
    query.update = (row: Record<string, unknown>) => { supabase.saved.push(row); return query; };
    query.insert = query.update;
    query.single = async () => ({ data: { id: "reading" }, error: null });
    return { auth: { getUser: async () => ({ data: { user: { id: "user" } } }) }, from: () => query };
  },
}));

import { createReading, updateReadingBirthInfo } from "@/services/saju/actions";

const SOLAR = { isLunar: false, isLeapMonth: false };
const birth = { year: 1990, month: 5, day: 5, minute: 0, ...SOLAR };
const countOf = (elements: object) => Object.values(elements).reduce((sum, count) => sum + count, 0);

describe("birth_date_accuracy", () => {
  beforeEach(() => { supabase.saved.length = 0; });

  it("leaves_out_the_hour_pillar_when_the_birth_time_is_unknown", () => {
    const unknown = analyzeSaju({ ...birth, hour: null });
    const known = analyzeSaju({ ...birth, hour: 0 });

    expect(unknown.pillars).toEqual({ year: known.pillars.year, month: known.pillars.month, day: known.pillars.day });
    expect(countOf(unknown.elements)).toBe(6);
    expect(countOf(known.elements)).toBe(8);
    expect(extractSajuSummary(unknown.pillars, unknown.elements).fourPillars.korean).toBe("경오 경진 경오");
  });

  it("tells_the_ai_that_the_birth_time_is_unknown", () => {
    const { pillars, elements } = analyzeSaju({ ...birth, hour: null });
    const { user } = buildSajuAnalysisPrompt({
      name: "홍길동", gender: "male", birthYear: 1990, birthMonth: 5, birthDay: 5, birthHour: null,
      pillars, elements, concerns: ["career"], currentYear: 2026,
    });

    expect(user).toContain("시주: 태어난 시간 미상");
    expect(user).toContain("총 6글자");
    expect(user).not.toContain("undefined");
  });

  it("uses_the_same_day_for_a_lunar_birthday_and_its_solar_date", async () => {
    // 음력 2020년 4월 5일 = 4월 27일, 윤4월 5일 = 5월 27일
    const solar = (month: number) => generateAdvancedSajuContext(2020, month, 27, 9, "male", SOLAR);
    const lunar = (isLeapMonth: boolean) =>
      generateAdvancedSajuContext(2020, 4, 5, 9, "male", { isLunar: true, isLeapMonth });

    expect(await lunar(false)).toBe(await solar(4));
    expect(await lunar(true)).toBe(await solar(5));
  });

  it("knows_which_lunar_months_are_doubled", () => {
    expect(hasLeapMonth(2020, 4)).toBe(true);
    expect(hasLeapMonth(2020, 5)).toBe(false);
    expect(hasLeapMonth(2021, 4)).toBe(false);
  });

  const edited = {
    name: "홍길동", gender: "male" as const, birthYear: 2020, birthMonth: 4, birthDay: 5,
    birthHour: null, isLunar: true, isLeapMonth: true,
  };
  const readingId = "11111111-1111-4111-8111-111111111111";

  it("keeps_the_leap_month_and_unknown_time_when_a_birthday_is_edited", async () => {
    expect(await updateReadingBirthInfo(readingId, edited)).toEqual({ error: null });

    const { pillars, elements } = analyzeSaju({ ...birth, year: 2020, month: 5, day: 27, hour: null });
    expect(supabase.saved[0]).toMatchObject({ is_lunar: true, is_leap_month: true, four_pillars: pillars, five_elements: elements });
  });

  it("rejects_a_leap_month_that_does_not_exist", async () => {
    const { error } = await updateReadingBirthInfo(readingId, { ...edited, birthMonth: 5 });
    const created = await createReading({ ...edited, birthMonth: 5, birthMinute: 0, concerns: ["other"] });

    expect(error).toContain("윤달이 없습니다");
    expect(created.error).toBe(error);
    expect(supabase.saved).toEqual([]);
  });
});
