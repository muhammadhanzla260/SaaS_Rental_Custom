/**
 * Live prices: start from the prices baked into the page (#rh-pricing), fetch the published ones from the app,
 * and update every [data-p] element and plan card when they differ. Scripts that compute with prices
 * (estimator, quiz) call onPricing(cb): cb runs now and again after a live update.
 */
import { normalizeSitePricing, sitePlan, type SitePlanId, type SitePricing } from '@rental/core/site-pricing';
import { priceText, PRICING_URL } from '~/data/plans';

const seed = document.getElementById('rh-pricing');
let current: SitePricing | null = seed ? normalizeSitePricing(JSON.parse(seed.textContent || 'null')) : null;
const listeners = new Set<(c: SitePricing) => void>();

export function onPricing(cb: (c: SitePricing) => void) {
  listeners.add(cb);
  if (current) cb(current);
}

function apply(c: SitePricing) {
  document.querySelectorAll<HTMLElement>('[data-p]').forEach((n) => {
    const v = priceText(c, n.dataset.p!);
    if (n.textContent !== v) n.textContent = v;
    n.classList.toggle('rh-none', !v);
  });
  document.querySelectorAll<HTMLElement>('[data-plan-card]').forEach((card) => {
    const p = sitePlan(c, card.dataset.planCard as SitePlanId);
    card.classList.toggle('pop', p.popular);
    card.querySelectorAll('[data-if="pop"]').forEach((x) => x.classList.toggle('rh-none', !p.popular));
    card.querySelectorAll('[data-if="from"]').forEach((x) => x.classList.toggle('rh-none', !p.from));
    card.querySelectorAll('[data-if="fixed"]').forEach((x) => x.classList.toggle('rh-none', p.from));
    card.querySelectorAll('.pc-amt').forEach((x) => x.classList.toggle('small', p.from));
  });
  // Property management and car rental: which state shows (prices, early access, coming soon) and each plan's list.
  document.querySelectorAll<HTMLElement>('[data-vstatus]').forEach((box) => {
    const v = c[box.dataset.vstatus as 'property' | 'cars'];
    box.querySelectorAll<HTMLElement>('[data-if-status]').forEach((x) => x.classList.toggle('rh-none', !x.dataset.ifStatus!.split(' ').includes(v.status)));
    v.plans.forEach((p) => {
      const card = box.querySelector<HTMLElement>(`[data-vplan="${p.id}"]`);
      if (!card) return;
      card.classList.toggle('pop', p.popular);
      card.querySelectorAll('[data-if="pop"]').forEach((x) => x.classList.toggle('rh-none', !p.popular));
      const ul = card.querySelector('[data-vfeats]');
      if (ul && JSON.stringify([...ul.children].map((li) => li.textContent)) !== JSON.stringify(p.features)) {
        ul.replaceChildren(...p.features.map((f) => Object.assign(document.createElement('li'), { textContent: f })));
      }
    });
  });
}

if (current) {
  fetch(PRICING_URL, { credentials: 'omit' })
    .then((r) => (r.ok ? r.json() : null))
    .then((raw) => {
      if (!raw) return;
      const next = normalizeSitePricing(raw);
      const same = (x: SitePricing) => JSON.stringify({ ...x, updatedAt: null });
      if (current && same(next) === same(current)) return;
      current = next;
      apply(next);
      listeners.forEach((cb) => cb(next));
    })
    .catch(() => { /* keep the built-in prices */ });
}
