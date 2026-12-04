import 'server-only';

/**
 * Car rental is on: each business chooses at sign-up whether it rents cars or event equipment (owner, 4 Dec 2026).
 * CARS_ENABLED=false is an emergency off switch only: sign-up/sign-in become event rental only, no new car rental
 * business can be created and the public car booking page is off. Unset (the normal case) means on.
 */
export const carsEnabled = () => process.env.CARS_ENABLED !== 'false';

/** Which kind of business a sign-up/sign-in page is for: events always; cars unless car rental is switched off. */
export const pickVertical = (asked: string | undefined | null): 'events' | 'cars' =>
  carsEnabled() ? (asked === 'events' ? 'events' : 'cars') : 'events';
