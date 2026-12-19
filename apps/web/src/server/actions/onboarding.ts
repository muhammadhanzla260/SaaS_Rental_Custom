'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { brandStepSchema, connectStepSchema, ONBOARDING_INVITE_ROLES, ONBOARDING_STEPS, profileStepSchema, warehouseStepSchema, type OnboardingStepKey } from '@rental/core';
import type { Role } from '@rental/kernel';
import { getIntegrations, launchWorkspace, listLocations, markOnboarding, saveBrandStep, saveConnectStep, saveLogo, saveProfileStep, saveWarehouseStep } from '@rental/db';
import { createInvitations, readUpload } from '@rental/platform';
import { createVehicle, startCarRental } from '@rental/cars/server';
import { invalid, type ActionResult } from '@rental/kernel';
import { requirePermission } from '../context';
import { db } from '../db';
import { sendInviteEmail } from '../invite-mail';
import { checkStripeKeys, connectStripeWebhook, planOldStripeWebhookRemoval, refuseConnectedChange } from '../stripe-check';
import { run } from './run';
import { carsEnabled } from '@/lib/features';

const done = (slug: string) => revalidatePath(`/onboarding/${slug}`);

export async function saveProfileStepAction(slug: string, input: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'settings.manage');
    const parsed = profileStepSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    await saveProfileStep(db, ctx.tenant.id, ctx.actor, parsed.data);
    done(slug);
    return { ok: true };
  });
}

/** Brand step: JSON payload + optional logo file (FormData). `removeLogo` clears it. */
export async function saveBrandStepAction(slug: string, formData: FormData): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'settings.manage');
    let payload: unknown;
    try { payload = JSON.parse(String(formData.get('payload') ?? '{}')); } catch { return { ok: false, error: 'The form could not be read. Reload and try again.' }; }
    const parsed = brandStepSchema.safeParse(payload);
    if (!parsed.success) return invalid(parsed.error);
    const file = await readUpload(formData.get('logo'));
    const logos: { logoFileId?: string | null } = {};
    if (file) logos.logoFileId = await saveLogo(db, ctx.tenant.id, ctx.user.id, file);
    else if (formData.get('removeLogo') === '1') logos.logoFileId = null;
    await saveBrandStep(db, ctx.tenant.id, ctx.actor, parsed.data, logos);
    revalidatePath(`/${slug}`, 'layout');
    done(slug);
    return { ok: true };
  });
}

export async function saveWarehouseStepAction(slug: string, input: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'settings.manage');
    const parsed = warehouseStepSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    await saveWarehouseStep(db, ctx.tenant.id, ctx.actor, parsed.data);
    done(slug);
    return { ok: true };
  });
}

export async function saveConnectStepAction(slug: string, input: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'settings.manage');
    const parsed = connectStepSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const saved = (await getIntegrations(db, ctx.tenant.id)).orgPayments;
    const linked = refuseConnectedChange(saved, parsed.data.payments);
    if (linked) return linked.result;
    const stripe = await checkStripeKeys(parsed.data.payments, saved);
    if (!stripe.ok) return stripe.result;
    // Old webhook out only after the save worked; then the new one is created (QM-24-02).
    const dropOld = await planOldStripeWebhookRemoval(ctx.tenant.id, saved, parsed.data.payments);
    await saveConnectStep(db, ctx.tenant.id, ctx.actor, parsed.data);
    await dropOld();
    if (parsed.data.payments.provider === 'stripe') await connectStripeWebhook(ctx.tenant.id, null, parsed.data.payments.secretKey).catch(() => null);
    await markOnboarding(db, ctx.tenant.id, 'connect', 'done', 4);
    done(slug);
    return { ok: true };
  });
}

const inviteRows = z
  .array(z.object({ email: z.email('Enter a valid email.'), role: z.enum(ONBOARDING_INVITE_ROLES as [Role, ...Role[]]) }))
  .max(25);

export async function saveTeamStepAction(slug: string, input: unknown): Promise<ActionResult<{ links: { email: string; url: string; delivered: boolean }[] }>> {
  return run<{ links: { email: string; url: string; delivered: boolean }[] }>(async () => {
    const ctx = await requirePermission(slug, 'members.manage');
    const rows = (Array.isArray(input) ? input : [])
      .map((r) => ({ email: String((r as { email?: string })?.email ?? '').trim(), role: (r as { role?: string })?.role }))
      .filter((r) => r.email);
    const parsed = inviteRows.safeParse(rows);
    if (!parsed.success) return invalid(parsed.error);
    const seen = new Set<string>();
    const unique = parsed.data.filter((r) => {
      const k = r.email.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const created = await createInvitations(db, ctx.tenant.id, ctx.actor, unique as { email: string; role: Exclude<Role, 'owner'> }[]);
    const links = [];
    for (const c of created) {
      const r = await sendInviteEmail({ email: c.invitation.email, role: c.invitation.role as Role, token: c.token, orgName: ctx.tenant.name, inviter: ctx.user.name });
      links.push({ email: c.invitation.email, url: r.url, delivered: r.delivered });
    }
    await markOnboarding(db, ctx.tenant.id, 'team', 'done', 5);
    done(slug);
    return { ok: true, data: { links } };
  });
}

export async function skipStepAction(slug: string, step: OnboardingStepKey): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'settings.manage');
    if (step !== 'connect' && step !== 'team') return { ok: false, error: 'This step cannot be skipped.' };
    const idx = ONBOARDING_STEPS.findIndex((s) => s.key === step);
    await markOnboarding(db, ctx.tenant.id, step, 'skipped', idx + 1);
    done(slug);
    return { ok: true };
  });
}

export async function launchAction(slug: string, plan: unknown): Promise<ActionResult> {
  return run(async () => {
    // Choosing the plan is billing (owner only), and only once, at the end of onboarding.
    const ctx = await requirePermission(slug, 'billing.manage');
    if (ctx.tenant.onboardedAt) return { ok: false, error: 'This workspace is already live, so its plan is not changed here.' };
    const p = z.enum(['starter', 'growth', 'scale']).safeParse(plan);
    if (!p.success) return { ok: false, error: 'Pick a plan.' };
    await launchWorkspace(db, ctx.tenant.id, ctx.actor, p.data);
    revalidatePath(`/${slug}`, 'layout');
    done(slug);
    return { ok: true };
  });
}

/**
 * "What do you rent?" (business step). Cars: switch on car rental and apply the country's starting
 * preset (classes, rates, extras, rules), so the workspace opens as a car rental business.
 */
export async function chooseRentalTypeAction(slug: string, rents: 'events' | 'cars'): Promise<ActionResult<{ preset: string | null }>> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'settings.manage');
    if (rents !== 'cars') return { ok: true, data: { preset: null } };
    if (!carsEnabled()) return { ok: false, error: 'Car rental is not available.' };
    const r = await startCarRental(db, ctx.tenant.id, { ...ctx.actor, role: ctx.role });
    revalidatePath(`/${slug}`, 'layout');
    done(slug);
    return { ok: true, data: { preset: r.preset } };
  });
}

const quickStart = z.object({
  car: z.object({
    classId: z.uuid('Pick a class.'),
    make: z.string().trim().min(2, 'Enter the make, like Nissan.').max(40),
    model: z.string().trim().min(1, 'Enter the model, like Sunny.').max(40),
    plate: z.string().trim().min(1, 'Enter the plate number.').max(20),
  }).nullable(),
  pay: z.enum(['counter', 'card']),
});

/**
 * Car Quick start (replaces the 6-step wizard for a car business: DR-17 to DR-26): the first car (optional)
 * and how customers pay, then the workspace goes live and Home shows the "Get ready" checklist.
 */
export async function carQuickStartAction(slug: string, input: unknown): Promise<ActionResult<{ href: string }>> {
  return run<{ href: string }>(async () => {
    const ctx = await requirePermission(slug, 'settings.manage');
    if (!carsEnabled() || !ctx.tenant.verticals.includes('cars')) return { ok: false, error: 'Car rental is not set up for this workspace.' };
    const parsed = quickStart.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const { car, pay } = parsed.data;
    if (car) {
      const home = (await listLocations(db, ctx.tenant.id)).find((l) => l.isPrimary) ?? (await listLocations(db, ctx.tenant.id))[0];
      if (!home) return { ok: false, error: 'Add a branch first in Settings › Locations.' };
      await createVehicle(db, ctx.tenant.id, ctx.actor, { classId: car.classId, make: car.make, model: car.model, plate: car.plate, homeLocationId: home.id, plateCategory: 'rental', odometerKm: 0, ownership: 'owned' } as never);
    }
    for (const [i, k] of (['profile', 'brand', 'warehouse'] as const).entries()) await markOnboarding(db, ctx.tenant.id, k, i === 0 ? 'done' : 'skipped', i + 1);
    // Card payments are connected later from the checklist; counter-only needs nothing.
    await markOnboarding(db, ctx.tenant.id, 'connect', pay === 'counter' ? 'done' : 'skipped', 4);
    await markOnboarding(db, ctx.tenant.id, 'team', 'skipped', 5);
    if (!ctx.tenant.onboardedAt) await launchWorkspace(db, ctx.tenant.id, ctx.actor, 'growth');
    revalidatePath(`/${slug}`, 'layout');
    return { ok: true, data: { href: `/${slug}` } };
  });
}
