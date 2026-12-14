/**
 * Product videos on the demo page: one full tour per product, filmed in a fictional demo business.
 * The .mp4 files sit next to their posters and captions in public/video/ and ship with the site
 * (the .mp4s are git-ignored; see README "Product videos"). Car rental has no video until it launches.
 */
/** optional: may not be on the server yet. The demo page shows a video only once its file answers, and
 * reads each video's length from the file, so uploading a new .mp4/.jpg/.vtt into /video needs no rebuild. */
export type Video = { id: string; front: 'events' | 'property'; title: string; tag: string; blurb: string; accent: string; optional?: boolean };

export const VIDEOS: Video[] = [
  { id: 'events-tour', front: 'events', title: 'Event & equipment rental', tag: 'Full tour', blurb: 'Customers, products, orders, payments, crews, reports and settings, step by step.', accent: '#2C4FE0' },
  { id: 'property-tour', front: 'property', title: 'Property management', tag: 'Full tour', blurb: 'Rent, owners, repairs, leasing, month end and owner payouts, step by step.', accent: '#0F6B4F', optional: true },
];

export const video = (id: string) => VIDEOS.find((v) => v.id === id);
