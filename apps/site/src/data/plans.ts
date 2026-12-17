/**
 * Public pricing (build spec v7 §5), edited in the platform console (app.renthatch.org/console/pricing).
 * The build bakes in the published prices (or the defaults); src/scripts/pricing.ts refreshes them in the browser,
 * so a console change shows on the live site without a rebuild. Every price on a page is an element with
 * data-p="<key>" whose text is priceText(config, key).
 */
import {
  addonPrice, DEFAULT_SITE_PRICING, estimateSitePrice, normalizeSitePricing, siteAddon, sitePlan, usd, yearlySaves,
  type SiteAddonId, type SiteCycle, type SitePlanId, type SitePricing, type SiteVerticalId,
} from '@rental/core/site-pricing';

export type PlanId = SitePlanId;
export type Cycle = SiteCycle;
export type Pricing = SitePricing;
export { DEFAULT_SITE_PRICING, estimateSitePrice as estimate, sitePlan as planOf, siteAddon as addonOf, usd, yearlySaves };

const APP = ((import.meta.env?.PUBLIC_APP_URL as string | undefined) ?? 'https://app.renthatch.org').replace(/\/$/, '');
export const PRICING_URL = `${APP}/api/public/site-pricing`;

let loading: Promise<SitePricing> | null = null;
/** Build time only: the published prices, or the defaults when the app cannot be reached in 5 s. */
export function loadPricing(): Promise<SitePricing> {
  loading ??= fetch(PRICING_URL, { signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? r.json() : null))
    .then((raw) => (raw ? normalizeSitePricing(raw) : DEFAULT_SITE_PRICING))
    .catch(() => DEFAULT_SITE_PRICING);
  return loading;
}

/**
 * Text for a price key ('' hides the element):
 * plan.<id>.<y|m>.pay | .was | plan.<id>.name|who|users|locations | offer.<id>.<y|m>
 * addon.<id>.<y|m> ("$9/user/mo") | addon.<id>.<y|m>.pay | .was | addon.<id>.name|what|on | yearlyBadge | yearlyLine
 * vp.<property|cars>.<plan>.<y|m> (amount) | .<y|m>.was | vp.<v>.<plan>.name|who|unit|note | vp.<v>.headline|intro
 */
export function priceText(c: SitePricing, key: string): string {
  const [kind, id, a, b] = key.split('.');
  // Both are claims about the prices, so they show only while the prices bear them out.
  if (kind === 'yearlyBadge') return yearlySaves(c) ? c.yearlyBadge : '';
  if (kind === 'yearlyLine') return yearlySaves(c) ? 'Pay yearly and pay less.' : '';
  if (kind === 'vp') {
    const v = c[id as SiteVerticalId];
    if (!v) return '';
    if (a === 'headline' || a === 'intro') return v[a];
    const p = v.plans.find((x) => x.id === a);
    if (!p) return '';
    const [field, sub] = key.split('.').slice(3);
    if (field === 'y' || field === 'm') {
      const pr = p[field];
      if (sub === 'was') return pr.was === null ? '' : usd(pr.was);
      return p.from ? `From ${usd(pr.pay)}` : usd(pr.pay);
    }
    return String(p[field as 'name' | 'who' | 'unit' | 'note'] ?? '');
  }
  if (kind === 'plan') {
    const p = sitePlan(c, id as SitePlanId);
    if (a === 'y' || a === 'm') {
      const pr = p[a];
      if (b === 'was') return pr.was === null ? '' : usd(pr.was);
      return p.from ? `From ${usd(pr.pay)}` : usd(pr.pay);
    }
    return String(p[a as 'name' | 'who' | 'users' | 'locations'] ?? '');
  }
  if (kind === 'offer') return sitePlan(c, id as SitePlanId)[a as SiteCycle].was === null ? '' : c.offerLabel;
  if (kind === 'addon') {
    const ad = siteAddon(c, id as SiteAddonId);
    if (a === 'y' || a === 'm') return b === 'pay' ? usd(ad[a].pay) : b === 'was' ? (ad[a].was === null ? '' : usd(ad[a].was!)) : addonPrice(ad, a);
    return String(ad[a as 'name' | 'what' | 'on'] ?? '');
  }
  return '';
}

/** schema.org offer for SoftwareApplication. */
export function offersJsonLd(c: SitePricing) {
  const fixed = c.plans.filter((p) => !p.from);
  return {
    '@type': 'AggregateOffer', priceCurrency: 'USD', category: 'subscription',
    lowPrice: String(Math.min(...fixed.map((p) => p.y.pay))), highPrice: String(Math.max(...fixed.map((p) => p.m.pay))),
  };
}
