import 'server-only';

/**
 * Car rental is hidden unless CARS_ENABLED=true (owner, 4 Dec 2026: sell event rental first). Hidden means: sign-up and
 * sign-in are for event rental only, a new car rental business cannot be created, and the public car booking page is
 * off. The code is there; nothing reaches it until the switch is on.
 */
export const carsEnabled = () => process.env.CARS_ENABLED === 'true';

/** Which kind of business a sign-up/sign-in page is for: events always; cars only when car rental is switched on. */
export const pickVertical = (asked: string | undefined | null): 'events' | 'cars' =>
  carsEnabled() ? (asked === 'events' ? 'events' : 'cars') : 'events';
