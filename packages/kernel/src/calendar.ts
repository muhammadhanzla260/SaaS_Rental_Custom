/**
 * Country calendars. Weekend days differ (UAE Sat–Sun since 2022; Qatar and Oman Fri–Sat; US Sat–Sun),
 * and branches add seasons (Ramadan, Eid, summer) as dated ranges. Pure: dates are wall-clock dates
 * ("2026-12-02") in the branch's own time zone.
 */

/** 0 = Sunday … 6 = Saturday (same as Date.getUTCDay). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

const WEEKENDS: Readonly<Record<string, readonly Weekday[]>> = {
  AE: [6, 0],
  QA: [5, 6],
  OM: [5, 6],
  SA: [5, 6],
  KW: [5, 6],
  BH: [5, 6],
  US: [6, 0],
};

export function weekendDays(country: string): readonly Weekday[] {
  return WEEKENDS[country.toUpperCase()] ?? [6, 0];
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseDate(date: string): { y: number; m: number; d: number } {
  const m = DATE_RE.exec(date);
  if (!m) throw new Error(`Not a date (YYYY-MM-DD): ${date}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) throw new Error(`Invalid date: ${date}`);
  return { y, m: mo, d };
}

export function weekdayOf(date: string): Weekday {
  const { y, m, d } = parseDate(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() as Weekday;
}

export function addDays(date: string, days: number): string {
  const { y, m, d } = parseDate(date);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function isWeekend(date: string, country: string): boolean {
  return weekendDays(country).includes(weekdayOf(date));
}

export type Season = { code: string; from: string; to: string; label?: string };

/** Seasons covering a date (inclusive range), in the order given. */
export function seasonsOn(date: string, seasons: readonly Season[]): Season[] {
  parseDate(date);
  return seasons.filter((s) => s.from <= date && date <= s.to);
}

/** Whole calendar days from a to b (b − a). */
export function daysBetween(a: string, b: string): number {
  const pa = parseDate(a);
  const pb = parseDate(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86_400_000);
}
