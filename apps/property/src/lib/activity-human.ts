/**
 * What counts as a person using the app, for the activity log. A tab left open logs nothing:
 * connection drops and tab switches happen by themselves, and time only counts while someone is
 * moving the mouse, typing, scrolling or tapping.
 */

/** Events that happen without anyone doing anything. Not sent, not stored, not shown. */
const UNATTENDED = new Set(['Went offline', 'Back online', 'Left page', 'Switched away from page']);
export const isUnattended = (name: string) => UNATTENDED.has(name);

/** The name of the row that carries how long someone actually worked on a page. */
export const ACTIVE_ROW = 'Active on';

/** A pause longer than this means nobody is there; the pause itself counts for nothing. */
export const IDLE_AFTER_MS = 60_000;
/** Less than this on a page is passing through: the "Opened" row already says so. */
export const MIN_ACTIVE_MS = 5_000;

/** Adds up the time between one input and the next, leaving out idle gaps. */
export function activeMeter() {
  let last: number | null = null;
  let total = 0;
  const add = (now: number) => {
    if (last !== null && now > last && now - last <= IDLE_AFTER_MS) total += now - last;
  };
  return {
    input(now: number) {
      add(now);
      last = now;
    },
    /** The active time since the last take, and a fresh start. */
    take(): number {
      const out = total;
      total = 0;
      last = null;
      return out;
    },
  };
}
