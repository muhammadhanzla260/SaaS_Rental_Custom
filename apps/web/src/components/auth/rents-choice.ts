import type { AuthChoice, AuthCopy } from '@rental/auth/ui';
import { carsEnabled } from '@/lib/features';
import { PROPERTY_CHOICE } from './property-choice';

/**
 * Events app sign-up asks what the business rents out (events or cars) until cars has its own app. Not asked
 * when cars is switched off. Carried between the auth screens as ?vertical=.
 */
export function rentsChoice(copy: AuthCopy, initial: 'events' | 'cars' | null): AuthChoice | undefined {
  if (!carsEnabled()) return undefined;
  return {
    name: 'rents', param: 'vertical', legend: copy.whatRent, required: copy.chooseRent, initial,
    options: [
      { value: 'events', label: copy.rentsEvents, sub: copy.rentsEventsSub },
      { value: 'cars', label: copy.rentsCars, sub: copy.rentsCarsSub },
    ],
    link: PROPERTY_CHOICE,
  };
}

/** The ?vertical= the events auth screens carry, or nothing. */
export const verticalQuery = (v: 'events' | 'cars' | null) => (v ? `vertical=${v}` : '');
