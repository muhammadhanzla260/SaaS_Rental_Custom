import 'server-only';

/**
 * Car rental is on: each business chooses at sign-up whether it rents cars or event equipment (owner, 4 Dec 2026).
 * CARS_ENABLED=false is an emergency off switch only: sign-up/sign-in become event rental only, no new car rental
 * business can be created and the public car booking page is off. Unset (the normal case) means on.
 */
export const carsEnabled = () => process.env.CARS_ENABLED !== 'false';

/**
 * The story beside the auth forms (QA F-01/F-11, 7 Dec 2026). Without a ?vertical, a neutral pitch for
 * every product in English: the car pitch (built for the Gulf, with Arabic) only when the link asks for cars.
 */
export type AuthHeroKind = 'cars' | 'events' | 'any';
export const authHeroFor = (asked: string | undefined | null): AuthHeroKind =>
  asked === 'cars' && carsEnabled() ? 'cars' : asked === 'events' ? 'events' : 'any';

/** Which kind of business a sign-up/sign-in page is for: events always; cars unless car rental is switched off. */
export const pickVertical = (asked: string | undefined | null): 'events' | 'cars' =>
  carsEnabled() ? (asked === 'events' ? 'events' : 'cars') : 'events';
