/**
 * Booking dates a person can mean (QA AM-01, AM-02, AM-16). Plain messages, shown next to the field.
 *   - return after pick-up, and at least an hour later
 *   - pick-up not in the past (15 minutes of slack for a walk-in at the counter)
 *   - pick-up at most 2 years ahead, rental at most 1 year long
 */
const MIN = 60_000;
const DAY = 86_400_000;
export const PERIOD_LIMITS = { pastSlackMin: 15, minLengthMin: 60, maxAheadDays: 730, maxLengthDays: 366 } as const;

export function periodProblem(pickupAt: Date, returnAt: Date, opts: { now?: Date; allowPast?: boolean } = {}): { field: 'pickupAt' | 'returnAt'; message: string } | null {
  const now = (opts.now ?? new Date()).getTime();
  const a = pickupAt.getTime();
  const b = returnAt.getTime();
  if (!Number.isFinite(a)) return { field: 'pickupAt', message: 'Enter the pick-up date and time.' };
  if (!Number.isFinite(b)) return { field: 'returnAt', message: 'Enter the return date and time.' };
  if (b <= a) return { field: 'returnAt', message: 'The return must be after the pick-up.' };
  if (b - a < PERIOD_LIMITS.minLengthMin * MIN) return { field: 'returnAt', message: 'A rental is at least 1 hour.' };
  if (b - a > PERIOD_LIMITS.maxLengthDays * DAY) return { field: 'returnAt', message: 'A rental can be at most 1 year. Split longer rentals into renewals.' };
  if (!opts.allowPast && a < now - PERIOD_LIMITS.pastSlackMin * MIN) return { field: 'pickupAt', message: 'The pick-up is in the past. Pick a time from now on.' };
  if (a > now + PERIOD_LIMITS.maxAheadDays * DAY) return { field: 'pickupAt', message: 'Bookings can be taken up to 2 years ahead.' };
  return null;
}
