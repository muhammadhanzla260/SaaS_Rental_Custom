/** "I have arrived" is pressed at the event venue (the customer's address), not the warehouse. */

/** Further than this from the event address when pressing "I have arrived" is worth a second look. */
export const FAR_FROM_VENUE_M = 300;

/** 240 → "240 m", 5807 → "5.8 km". */
export function distanceText(m: number): string {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`;
}

/** "Arrived at the venue · 240 m from the event address" (or without the distance when there was no GPS fix). */
export function arrivedText(m: number | null | undefined): string {
  return m != null ? `Arrived at the venue · ${distanceText(m)} from the event address` : 'Arrived at the venue';
}
