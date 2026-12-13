/**
 * Public pricing (build spec v7 §5). USD per month. Yearly is 20% below monthly on every plan.
 * Event and car rental run on the same plans and add-ons. Property has no published price.
 */
export type PlanId = 'start' | 'grow' | 'scale' | 'custom';
export type Cycle = 'y' | 'm';

export const PLANS = [
  { id: 'start', name: 'Start', y: 29, m: 35, who: 'Owner-operators getting off spreadsheets', users: 'Owner account', locations: '1' },
  { id: 'grow', name: 'Grow', y: 69, m: 87, who: 'Growing teams with crews and e-signed contracts', users: 'Owner + 5', locations: '1', popular: true },
  { id: 'scale', name: 'Scale', y: 149, m: 187, who: 'Multi-location operators', users: 'Owner + 10', locations: '1, more at $29/mo ($37 monthly)' },
  { id: 'custom', name: 'Custom', y: 349, m: 349, who: 'Large fleets and franchises', users: 'Owner + 20, more on request', locations: 'Custom', from: true },
] as const satisfies readonly { id: PlanId; name: string; y: number; m: number; who: string; users: string; locations: string; popular?: boolean; from?: boolean }[];

export const plan = (id: PlanId) => PLANS.find((p) => p.id === id)!;
export const EXTRA_LOCATION = { y: 29, m: 37 } as const;

export const ADDONS = [
  { id: 'web', name: 'Website Builder', y: '$19/mo', m: '$24/mo', on: 'All plans', what: 'A full rental website on your domain with live availability and checkout' },
  { id: 'pos', name: 'Mobile Point of Sale', y: '$9/user/mo', m: '$12/user/mo', on: 'All plans', what: 'Take payments and create orders on site from a phone' },
  { id: 'scan', name: 'Barcode Scanning', y: '$9/user/mo', m: '$12/user/mo', on: 'Grow, Scale', what: 'Scan units out and back in from the crew app' },
  { id: 'del', name: 'Deliveries', y: '$9/mo', m: '$9/mo', on: 'All plans', what: 'Route planning, live crew GPS, “crew on the way” texts and map links' },
  { id: 'loc', name: 'Extra Location', y: '$29/location/mo', m: '$37/location/mo', on: 'Scale', what: 'Separate stock, availability and pickup point per location' },
] as const;

export type EstimateInput = { users: number; locations: number; cycle: Cycle; web?: boolean; pos?: boolean; del?: boolean };

/** The pricing-page estimator. Extra locations exist only on Scale. */
export function estimate(i: EstimateInput) {
  const y = i.cycle === 'y';
  let id: PlanId = 'start';
  if (i.users > 1 || i.locations > 1) id = 'grow';
  if (i.users > 6 || i.locations > 1) id = 'scale';
  if (i.users > 11 || i.locations > 5) id = 'custom';
  const p = plan(id);
  const base = id === 'custom' ? 349 : y ? p.y : p.m;
  const locations = id === 'scale' ? Math.max(0, i.locations - 1) * (y ? EXTRA_LOCATION.y : EXTRA_LOCATION.m) : 0;
  const addons = (i.web ? (y ? 19 : 24) : 0) + (i.pos ? (y ? 9 : 12) * i.users : 0) + (i.del ? 9 : 0);
  return { plan: p, base, locations, addons, total: base + locations + addons };
}

/** schema.org offer for SoftwareApplication. */
export function offersJsonLd() {
  return { '@type': 'AggregateOffer', lowPrice: String(plan('start').y), highPrice: String(plan('scale').m), priceCurrency: 'USD', category: 'subscription' };
}
