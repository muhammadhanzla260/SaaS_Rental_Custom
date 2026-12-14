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
export type SitePricing = {
  /** Badge on the Yearly toggle, e.g. "Save 20%". Empty hides it. */
  yearlyBadge: string;
  /** Optional ribbon on every plan with a crossed-out price, e.g. "Launch offer". */
  offerLabel: string;
  plans: SitePlan[];
  addons: SiteAddon[];
  updatedAt: string | null;
};

const P = (pay: number, was: number | null = null): SitePrice => ({ pay, was });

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
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

/* ---------- display + estimator ---------- */
export const usd = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
export const sitePlan = (c: SitePricing, id: SitePlanId) => c.plans.find((p) => p.id === id)!;
export const siteAddon = (c: SitePricing, id: SiteAddonId) => c.addons.find((a) => a.id === id)!;
const UNIT = { mo: '/mo', user: '/user/mo', location: '/location/mo' } as const;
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
