'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { normalizeSitePricing, SITE_ADDON_IDS, SITE_PLAN_IDS, SITE_VFEATURES_MAX, SITE_VPLAN_IDS, yearlyDearer } from '@rental/core/site-pricing';
import { setSitePricing } from '@rental/db';
import { invalid, type ActionResult } from '@rental/kernel';
import { requirePlatformAdmin } from '../context';
import { db } from '../db';
import { run } from './run';

const amount = z.number().min(0, 'Use 0 or more.').max(100000, 'Too large.');
const price = z
  .object({ pay: amount, was: amount.nullable() })
  .refine((p) => p.was === null || p.was > p.pay, { message: 'The crossed-out price must be higher than the payable price.', path: ['was'] });
const text = (max: number) => z.string().trim().max(max);
const limit = z.number().int().min(1).max(10000).nullable();

/** Property management or car rental: a status, two texts and a fixed set of plans. */
const vertical = (ids: string[]) =>
  z.object({
    status: z.enum(['live', 'early', 'soon']),
    headline: text(120),
    intro: text(400),
    plans: z
      .array(z.object({
        id: z.enum(ids as [string, ...string[]]),
        name: text(40).min(1, 'Enter a name.'),
        who: text(200),
        unit: text(30),
        note: text(80),
        popular: z.boolean(),
        from: z.boolean(),
        features: z.array(text(120)).max(SITE_VFEATURES_MAX, `Up to ${SITE_VFEATURES_MAX} lines.`),
        y: price,
        m: price,
      }))
      .length(ids.length),
  });

const schema = z.object({
  yearlyBadge: text(40),
  offerLabel: text(40),
  plans: z
    .array(z.object({
      id: z.enum(SITE_PLAN_IDS as [string, ...string[]]),
      name: text(40).min(1, 'Enter a name.'),
      who: text(200),
      users: text(80),
      locations: text(80),
      popular: z.boolean(),
      from: z.boolean(),
      maxUsers: limit,
      maxLocations: limit,
      includedLocations: z.number().int().min(1).max(10000),
      y: price,
      m: price,
    }))
    .length(SITE_PLAN_IDS.length),
  addons: z
    .array(z.object({ id: z.enum(SITE_ADDON_IDS as [string, ...string[]]), name: text(60).min(1, 'Enter a name.'), what: text(200), on: text(60), unit: z.enum(['mo', 'user', 'location']), y: price, m: price }))
    .length(SITE_ADDON_IDS.length),
  property: vertical(SITE_VPLAN_IDS.property),
  cars: vertical(SITE_VPLAN_IDS.cars),
});

/** Publish new website prices. The site picks them up within about two minutes; no rebuild needed. */
export async function saveSitePricingAction(input: unknown): Promise<ActionResult<{ updatedAt: string }>> {
  const admin = await requirePlatformAdmin();
  return run<{ updatedAt: string }>(async () => {
    const parsed = schema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    for (const list of [parsed.data.plans, parsed.data.property.plans, parsed.data.cars.plans]) {
      if (list.filter((p) => p.popular).length > 1) return { ok: false, error: 'Mark at most one plan as most popular in each business.' };
    }
    // The website says yearly costs less, so it must (QA AL-04).
    for (const list of [parsed.data.plans, parsed.data.addons, parsed.data.property.plans, parsed.data.cars.plans]) {
      const dearer = yearlyDearer(list);
      if (dearer.length) return { ok: false, error: `${dearer.join(', ')}: the yearly price per month is higher than the monthly price. Lower the yearly price or raise the monthly one.` };
    }
    const config = normalizeSitePricing({ ...parsed.data, updatedAt: null });
    const updatedAt = await setSitePricing(db, admin.user.id, config);
    revalidatePath('/console/pricing');
    return { ok: true, data: { updatedAt }, message: 'Prices published. The website shows them within about two minutes.' };
  });
}
