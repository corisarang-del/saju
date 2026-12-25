/** 생일 입력에서 고르는 달력. 음력 윤달은 같은 번호의 평달과 다른 날이다. */
export type CalendarChoice = 'solar' | 'lunar' | 'leap';

export const CALENDAR_LABELS: Record<CalendarChoice, string> = {
  solar: '양력',
  lunar: '음력',
  leap: '음력 윤달',
};

export const CALENDAR_CHOICES = Object.keys(CALENDAR_LABELS) as CalendarChoice[];

export function toCalendarChoice(isLunar?: boolean | null, isLeapMonth?: boolean | null): CalendarChoice {
  if (!isLunar) return 'solar';
  return isLeapMonth ? 'leap' : 'lunar';
}

export function fromCalendarChoice(choice: CalendarChoice) {
  return { isLunar: choice !== 'solar', isLeapMonth: choice === 'leap' };
}
