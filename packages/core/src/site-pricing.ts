/**
 * Public pricing for the marketing site (renthatch.org), edited in the platform console (Plans & pricing).
 * Every amount is USD per month. `pay` is what the customer pays; `was` is an optional crossed-out price.
 * No dependencies: the site's browser bundle imports this file.
 */
export type SitePlanId = 'start' | 'grow' | 'scale' | 'custom';
export type SiteAddonId = 'web' | 'pos' | 'scan' | 'del' | 'loc';
export type SiteCycle = 'y' | 'm';
export type SitePrice = { pay: number; was: number | null };

export type SitePlan = {
  id: SitePlanId;
  name: string;
  who: string;
  /** Comparison-table text. */
  users: string;
  locations: string;
  popular: boolean;
  /** Show as "From $X" (no fixed price). */
  from: boolean;
  /** Estimator limits; null = no limit. */
  maxUsers: number | null;
  maxLocations: number | null;
  /** Locations included before the Extra Location add-on applies. */
  includedLocations: number;
  y: SitePrice;
  m: SitePrice;
};
export type SiteAddon = { id: SiteAddonId; name: string; what: string; on: string; unit: 'mo' | 'user' | 'location'; y: SitePrice; m: SitePrice };
/**
 * Property management and car rental pricing (edited in the same console, one tab per business).
 * status: 'live' shows the prices; 'early' shows the plans without amounts (early access, priced on a call);
 * 'soon' shows a coming-soon panel instead of plans.
 */
export type SiteVerticalId = 'property' | 'cars';
export type SiteVerticalStatus = 'live' | 'early' | 'soon';
export type SiteVPlan = {
  id: string;
  name: string;
  who: string;
  /** Text after the amount, e.g. "/door/mo" or "/vehicle/mo". */
  unit: string;
  /** Small print under the price, e.g. "Minimum 25 doors". */
  note: string;
  popular: boolean;
  from: boolean;
  features: string[];
  y: SitePrice;
  m: SitePrice;
};
export type SiteVPricing = { status: SiteVerticalStatus; headline: string; intro: string; plans: SiteVPlan[] };

export type SitePricing = {
  /** Badge on the Yearly toggle, e.g. "Save 20%". Empty hides it. */
  yearlyBadge: string;
  /** Optional ribbon on every plan with a crossed-out price, e.g. "Launch offer". */
  offerLabel: string;
  plans: SitePlan[];
  addons: SiteAddon[];
  property: SiteVPricing;
  cars: SiteVPricing;
  updatedAt: string | null;
};

const P = (pay: number, was: number | null = null): SitePrice => ({ pay, was });
const vp = (id: string, name: string, who: string, unit: string, note: string, features: string[], y: SitePrice, m: SitePrice, popular = false, from = false): SiteVPlan =>
  ({ id, name, who, unit, note, popular, from, features, y, m });

/** Fixed plan ids per business; the console edits names, text and prices, not the ids. */
export const SITE_VPLAN_IDS: Record<SiteVerticalId, string[]> = { property: ['essentials', 'growth', 'portfolio'], cars: ['start', 'fleet', 'enterprise'] };
export const SITE_VFEATURES_MAX = 8;

/** Defaults until the owner sets them in the console. Property amounts are placeholders, hidden while status is 'early'. */
export const DEFAULT_PROPERTY_PRICING: SiteVPricing = {
  status: 'early',
  headline: 'Pricing that grows with your doors.',
  intro: 'Priced per door you manage. Early-access members get their price on a short call, set up with them.',
  plans: [
    vp('essentials', 'Essentials', 'Owner-managers and small portfolios', '/door/mo', '', ['Rent billing and online payments', 'Owner and tenant portals', 'Work orders with vendor job links', 'Trust account matched to the bank', 'Owner statements'], P(1.5), P(2)),
    vp('growth', 'Growth', 'Growing management companies', '/door/mo', '', ['Everything in Essentials', 'Leasing, screening and e-signing', 'Owner payouts with two-person release', 'Move-out inspections and deposit letters', 'Approval limits per owner'], P(2.5), P(3), true),
    vp('portfolio', 'Portfolio', 'Brokerages with large trust accounts', '/door/mo', 'Priced on a call', ['Everything in Growth', 'Several trust accounts and entities', 'Custom approval rules', 'Help moving from your old system', 'Named support contact'], P(2), P(2), false, true),
  ],
};
export const DEFAULT_CARS_PRICING: SiteVPricing = {
  status: 'soon',
  headline: 'Car rental pricing arrives with car rental.',
  intro: 'Car and vehicle rental is coming soon. Get notified and you will see the plans first.',
  plans: [
    vp('start', 'Start', 'Small fleets', '/vehicle/mo', '', ['Fleet calendar', 'License and ID checks', 'Pickup and return inspections', 'Deposit holds'], P(5), P(6)),
    vp('fleet', 'Fleet', 'Growing fleets with several locations', '/vehicle/mo', '', ['Everything in Start', 'Mileage, fuel and extras charged at return', 'Maintenance by mileage', 'Several locations'], P(4), P(5), true),
    vp('enterprise', 'Enterprise', 'Large fleets and franchises', '/vehicle/mo', 'Priced on a call', ['Everything in Fleet', 'Single sign-on', 'Custom integrations', 'Named support contact'], P(3), P(3), false, true),
  ],
};

export const DEFAULT_SITE_PRICING: SitePricing = {
  yearlyBadge: 'Save up to 20%',
  offerLabel: '',
  plans: [
    { id: 'start', name: 'Start', who: 'Owner-operators getting off spreadsheets', users: 'Owner account', locations: '1', popular: false, from: false, maxUsers: 1, maxLocations: 1, includedLocations: 1, y: P(29), m: P(35) },
    { id: 'grow', name: 'Grow', who: 'Growing teams with crews and e-signed contracts', users: 'Owner + 5', locations: '1', popular: true, from: false, maxUsers: 6, maxLocations: 1, includedLocations: 1, y: P(69), m: P(87) },
    { id: 'scale', name: 'Scale', who: 'Multi-location operators', users: 'Owner + 10', locations: '1, more as an add-on', popular: false, from: false, maxUsers: 11, maxLocations: 5, includedLocations: 1, y: P(149), m: P(187) },
    { id: 'custom', name: 'Custom', who: 'Large fleets and franchises', users: 'Owner + 20, more on request', locations: 'Custom', popular: false, from: true, maxUsers: null, maxLocations: null, includedLocations: 1, y: P(349), m: P(349) },
  ],
  addons: [
    { id: 'web', name: 'Website Builder', what: 'A full rental website on your domain with live availability and checkout', on: 'All plans', unit: 'mo', y: P(19), m: P(24) },
    { id: 'pos', name: 'Mobile Point of Sale', what: 'Take payments and create orders on site from a phone', on: 'All plans', unit: 'user', y: P(9), m: P(12) },
    { id: 'scan', name: 'Barcode Scanning', what: 'Scan units out and back in from the crew app', on: 'Grow, Scale', unit: 'user', y: P(9), m: P(12) },
    { id: 'del', name: 'Deliveries', what: 'Route planning, live crew GPS, “crew on the way” texts and map links', on: 'All plans', unit: 'mo', y: P(9), m: P(9) },
    { id: 'loc', name: 'Extra Location', what: 'Separate stock, availability and pickup point per location', on: 'Scale', unit: 'location', y: P(29), m: P(37) },
  ],
  property: DEFAULT_PROPERTY_PRICING,
  cars: DEFAULT_CARS_PRICING,
  updatedAt: null,
};

export const SITE_PLAN_IDS: SitePlanId[] = ['start', 'grow', 'scale', 'custom'];
export const SITE_ADDON_IDS: SiteAddonId[] = ['web', 'pos', 'scan', 'del', 'loc'];

/* ---------- reading untrusted JSON (site fetch, DB) ---------- */
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, d: string, max = 200) => (typeof v === 'string' ? v.slice(0, max) : d);
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e6 ? Math.round(v * 100) / 100 : d);
const numOrNull = (v: unknown, d: number | null) => (v === null ? null : typeof v === 'number' ? num(v, d ?? 0) : d);
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const price = (v: unknown, d: SitePrice): SitePrice => {
  if (!isObj(v)) return d;
  const pay = num(v.pay, d.pay);
  const was = numOrNull(v.was, d.was);
  return { pay, was: was !== null && was > pay ? was : null };
};

const STATUSES: SiteVerticalStatus[] = ['live', 'early', 'soon'];
/** One business's pricing from untrusted JSON: unknown fields fall back to the defaults, plan ids stay fixed. */
export function normalizeVPricing(raw: unknown, d: SiteVPricing): SiteVPricing {
  if (!isObj(raw)) return d;
  const list = Array.isArray(raw.plans) ? raw.plans : [];
  return {
    status: STATUSES.includes(raw.status as SiteVerticalStatus) ? (raw.status as SiteVerticalStatus) : d.status,
    headline: str(raw.headline, d.headline, 120),
    intro: str(raw.intro, d.intro, 400),
    plans: d.plans.map((dp) => {
      const r = (list.find((x) => isObj(x) && x.id === dp.id) as Record<string, unknown> | undefined) ?? {};
      const feats = Array.isArray(r.features) ? r.features.filter((f): f is string => typeof f === 'string' && f.trim() !== '').map((f) => f.slice(0, 120)).slice(0, SITE_VFEATURES_MAX) : dp.features;
      return {
        id: dp.id, name: str(r.name, dp.name, 40), who: str(r.who, dp.who), unit: str(r.unit, dp.unit, 30), note: str(r.note, dp.note, 80),
        popular: bool(r.popular, dp.popular), from: bool(r.from, dp.from), features: feats, y: price(r.y, dp.y), m: price(r.m, dp.m),
      };
    }),
  };
}

/** Any JSON in, a complete SitePricing out: unknown or bad fields fall back to the defaults, ids stay fixed. */
export function normalizeSitePricing(raw: unknown): SitePricing {
  const d = DEFAULT_SITE_PRICING;
  if (!isObj(raw)) return d;
  const byId = (list: unknown, id: string) => (Array.isArray(list) ? (list.find((x) => isObj(x) && x.id === id) as Record<string, unknown> | undefined) : undefined);
  return {
    yearlyBadge: str(raw.yearlyBadge, d.yearlyBadge, 40),
    offerLabel: str(raw.offerLabel, d.offerLabel, 40),
    plans: d.plans.map((dp) => {
      const r = byId(raw.plans, dp.id) ?? {};
      return {
        id: dp.id, name: str(r.name, dp.name, 40), who: str(r.who, dp.who), users: str(r.users, dp.users, 80), locations: str(r.locations, dp.locations, 80),
        popular: bool(r.popular, dp.popular), from: bool(r.from, dp.from),
        maxUsers: numOrNull(r.maxUsers, dp.maxUsers), maxLocations: numOrNull(r.maxLocations, dp.maxLocations),
        includedLocations: Math.max(1, Math.round(num(r.includedLocations, dp.includedLocations))),
        y: price(r.y, dp.y), m: price(r.m, dp.m),
      };
    }),
    addons: d.addons.map((da) => {
      const r = byId(raw.addons, da.id) ?? {};
      return { id: da.id, name: str(r.name, da.name, 60), what: str(r.what, da.what), on: str(r.on, da.on, 60), unit: da.unit, y: price(r.y, da.y), m: price(r.m, da.m) };
    }),
    property: normalizeVPricing(raw.property, d.property),
    cars: normalizeVPricing(raw.cars, d.cars),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

/* ---------- display + estimator ---------- */
export const usd = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
export const sitePlan = (c: SitePricing, id: SitePlanId) => c.plans.find((p) => p.id === id)!;
export const siteAddon = (c: SitePricing, id: SiteAddonId) => c.addons.find((a) => a.id === id)!;
const UNIT = { mo: '/mo', user: '/user/mo', location: '/location/mo' } as const;
/** Plans where paying yearly costs more than paying monthly: the page would contradict its own "pay yearly and save". */
export const yearlyDearer = (plans: { name: string; y: SitePrice; m: SitePrice }[]) => plans.filter((p) => p.y.pay > p.m.pay).map((p) => p.name);
/** Every event plan with a fixed price is cheaper yearly: only then does the site say so. */
export const yearlySaves = (c: SitePricing) => c.plans.filter((p) => !p.from).every((p) => p.y.pay < p.m.pay);
/** "$19/mo", "$9/user/mo". */
export const addonPrice = (a: SiteAddon, cycle: SiteCycle) => `${usd(a[cycle].pay)}${UNIT[a.unit]}`;

export type SiteEstimateInput = { users: number; locations: number; cycle: SiteCycle; web?: boolean; pos?: boolean; del?: boolean };

/** The pricing-page estimator: the first plan whose limits fit, plus extra locations and chosen add-ons. */
export function estimateSitePrice(c: SitePricing, i: SiteEstimateInput) {
  const fits = (p: SitePlan) => (p.maxUsers === null || i.users <= p.maxUsers) && (p.maxLocations === null || i.locations <= p.maxLocations);
  const plan = c.plans.find(fits) ?? c.plans[c.plans.length - 1]!;
  const base = plan[i.cycle].pay;
  const extra = plan.maxLocations === null || plan.maxLocations > plan.includedLocations ? Math.max(0, i.locations - plan.includedLocations) : 0;
  const locations = plan.from ? 0 : extra * siteAddon(c, 'loc')[i.cycle].pay;
  const a = (id: SiteAddonId) => siteAddon(c, id)[i.cycle].pay;
  const addons = (i.web ? a('web') : 0) + (i.pos ? a('pos') * i.users : 0) + (i.del ? a('del') : 0);
  const r = (n: number) => Math.round(n * 100) / 100;
  return { plan, base, locations: r(locations), addons: r(addons), total: r(base + locations + addons) };
}
