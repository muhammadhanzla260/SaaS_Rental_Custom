/**
 * Working days for the trust deposit rule (TREC §535.146: deposit by the close of the second working day
 * after receipt). A working day is Monday to Friday except the days Federal Reserve banks close. A holiday
 * on a Sunday is kept on the Monday; one on a Saturday is not moved (the banks open on the Friday).
 * Dates are plain 'YYYY-MM-DD' strings, worked in UTC so no time zone can shift them.
 */
const iso = (d: Date) => d.toISOString().slice(0, 10);
const at = (s: string) => new Date(`${s}T00:00:00Z`);
const ymd = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

/** The nth weekday (0 = Sunday) of a month; n = -1 for the last one. */
function nth(y: number, m: number, weekday: number, n: number) {
  if (n > 0) {
    const first = ymd(y, m, 1);
    return ymd(y, m, 1 + ((weekday - first.getUTCDay() + 7) % 7) + (n - 1) * 7);
  }
  const last = ymd(y, m + 1, 0);
  return ymd(y, m, last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7));
}

const observed = (d: Date) => (d.getUTCDay() === 0 ? ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate() + 1) : d);

/** The days Federal Reserve banks are closed in a year. */
export function bankHolidays(year: number): string[] {
  return [
    observed(ymd(year, 1, 1)), nth(year, 1, 1, 3), nth(year, 2, 1, 3), nth(year, 5, 1, -1), observed(ymd(year, 6, 19)), observed(ymd(year, 7, 4)),
    nth(year, 9, 1, 1), nth(year, 10, 1, 2), observed(ymd(year, 11, 11)), nth(year, 11, 4, 4), observed(ymd(year, 12, 25)),
  ].map(iso);
}

const holidayCache = new Map<number, Set<string>>();
const holidays = (year: number) => {
  let h = holidayCache.get(year);
  if (!h) holidayCache.set(year, (h = new Set(bankHolidays(year))));
  return h;
};

export function isWorkingDay(date: string): boolean {
  const d = at(date);
  const w = d.getUTCDay();
  return w !== 0 && w !== 6 && !holidays(d.getUTCFullYear()).has(date);
}

/** The date `n` working days after `date` (the day itself does not count). */
export function addWorkingDays(date: string, n: number): string {
  const d = at(date);
  let left = n;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (isWorkingDay(iso(d))) left -= 1;
  }
  return iso(d);
}
