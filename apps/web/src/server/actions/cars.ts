'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { carsSettings, COUNTRY_PACKS, periodProblem, PricingError, SETTING_UNITS, type CountryCode } from '@rental/cars';
import {
  addVehiclePhotos, coverVehiclePhoto, removeVehiclePhoto, useAsModelPhoto,
  classFreeCount,
  applyPreset, cancelReservation, modifyReservation, previewSettingImpact, updateVehicle, confirmReservation, createModel, createVehicle, holdReservation, quoteFromStore, setVehicleStatus, upsertExtra, upsertProtection, upsertRatePlan,
} from '@rental/cars/server';
import { format, money, parseMajor, percentLabel } from '@rental/kernel';
import { publishSettingDrafts, saveSettingDraft } from '@rental/platform';
import type { ActionResult } from '@/lib/result';
import { requirePermission, requireView } from '../context';
import { db } from '../db';
import { readUpload, run } from './run';

/** Major-unit text ("199", "12.500") → minor units in the workspace currency; blank → null. */
function minor(text: unknown, currency: string): number | null {
  if (text === null || text === undefined || String(text).trim() === '') return null;
  return parseMajor(String(text), currency).amount;
}

function req(text: unknown, currency: string, label: string): number {
  const v = minor(text, currency);
  if (v === null) throw new FieldError(`${label} is required`);
  return v;
}

class FieldError extends Error {}

const FIELD_NAMES: Record<string, string> = { odometerKm: 'Odometer', investorShareBp: 'Revenue share', classId: 'Class', homeLocationId: 'Home branch', pickupAt: 'Pick-up', returnAt: 'Return', age: 'Driver age' };

/** A validator message in plain words (AM-09): "Too small: expected number to be >=1990" → "Year must be at least 1990". */
function plainIssue(i: z.core.$ZodIssue): string {
  const key = String(i.path.at(-1) ?? '');
  const field = FIELD_NAMES[key] ?? (key ? key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()) : 'This field');
  if (!/^(Too small|Too big|Invalid input|Expected)/i.test(i.message)) return i.message;
  if (i.code === 'too_small') return `${field} must be at least ${String((i as { minimum?: unknown }).minimum)}.`;
  if (i.code === 'too_big') return `${field} must be at most ${String((i as { maximum?: unknown }).maximum)}.`;
  if (i.code === 'invalid_type') return `${field} is missing or not valid.`;
  return `Check ${field.toLowerCase()}.`;
}

async function guarded<T>(fn: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  return run(async () => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof FieldError) return { ok: false, error: e.message };
      if (e instanceof z.ZodError) return { ok: false, error: e.issues[0] ? plainIssue(e.issues[0]) : 'Check the form.' };
      if (e instanceof Error && e.name === 'MoneyError') return { ok: false, error: `Amount: ${e.message}` };
      // Pricing refusals are plain sentences (e.g. a return before the pick-up): show them, not "Something went wrong" (AM-02).
      if (e instanceof PricingError) return { ok: false, error: e.message.endsWith('.') ? e.message : `${e.message}.` };
      throw e;
    }
  });
}

export async function applyPresetAction(slug: string, presetCode: string): Promise<ActionResult<{ summary: string }>> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'rules.manage');
    const r = await applyPreset(db, ctx.tenant.id, { ...ctx.actor, role: ctx.role }, presetCode);
    revalidatePath(`/${slug}`, 'layout');
    return { ok: true, data: { summary: `${r.classes} classes, ${r.ratePlans} rate plans, ${r.extras} extras, ${r.protection} protection plans, ${r.settings} settings, ${r.rules} rules` } };
  });
}

export async function createModelAction(slug: string, raw: { classId: string; make: string; model: string; seats: number; transmission: 'automatic' | 'manual'; fuel: 'petrol' | 'diesel' | 'hybrid' | 'electric' }): Promise<ActionResult> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'catalog.manage');
    await createModel(db, ctx.tenant.id, ctx.actor, raw);
    revalidatePath(`/${slug}/fleet`);
    return { ok: true, message: `${raw.make} ${raw.model} added` };
  });
}

type VehicleForm = Record<string, string | undefined>;

/** The car form's text values → the typed command input (money in the currency's decimals). */
function vehicleFromForm(f: VehicleForm, currency: string) {
  const int = (k: string) => (f[k]?.trim() ? Number(f[k]) : null);
  const share = f.investorSharePct?.trim() ? Math.round(Number(f.investorSharePct) * 100) : null;
  if (share !== null && !Number.isFinite(share)) throw new FieldError('Revenue share is a percentage');
  for (const k of ['year', 'seats', 'doors', 'odometerKm']) if (f[k]?.trim() && !Number.isInteger(Number(f[k]))) throw new FieldError(`${k === 'odometerKm' ? 'Odometer' : k[0]!.toUpperCase() + k.slice(1)} must be a whole number`);
  return {
    make: f.make, model: f.model, classId: f.classId || undefined, homeLocationId: f.homeLocationId!,
    plate: f.plate ?? '', plateCode: f.plateCode, plateEmirate: f.plateEmirate, plateCategory: (f.plateCategory || 'rental') as 'rental',
    registrationNumber: f.registrationNumber, registrationExpiry: f.registrationExpiry || null,
    vin: f.vin, engineNumber: f.engineNumber,
    year: int('year'), bodyType: (f.bodyType || null) as never, colour: f.colour, seats: int('seats'), doors: int('doors'),
    transmission: (f.transmission || null) as never, fuel: (f.fuel || null) as never, odometerKm: int('odometerKm') ?? 0,
    insuranceCompany: f.insuranceCompany, insurancePolicy: f.insurancePolicy, insuranceExpiry: f.insuranceExpiry || null,
    ownership: (f.ownership || 'owned') as 'owned', ownerName: f.ownerName, investorShareBp: share,
    monthlyCost: minor(f.monthlyCost, currency), purchaseCost: minor(f.purchaseCost, currency), purchasedOn: f.purchasedOn || null,
    salikTag: f.salikTag, gpsDeviceId: f.gpsDeviceId, notes: f.notes,
  };
}

export async function createVehicleAction(slug: string, f: VehicleForm): Promise<ActionResult<{ id: string }>> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'catalog.manage');
    const row = await createVehicle(db, ctx.tenant.id, ctx.actor, vehicleFromForm(f, ctx.tenant.currency));
    revalidatePath(`/${slug}/fleet`);
    return { ok: true, data: { id: row.id }, message: `${[f.plateCode, f.plate].filter(Boolean).join(' ').toUpperCase()} added to the fleet` };
  });
}

export async function updateVehicleAction(slug: string, vehicleId: string, f: VehicleForm): Promise<ActionResult> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'catalog.manage');
    await updateVehicle(db, ctx.tenant.id, ctx.actor, vehicleId, vehicleFromForm(f, ctx.tenant.currency));
    revalidatePath(`/${slug}/fleet`);
    revalidatePath(`/${slug}/fleet/vehicles/${vehicleId}`);
    return { ok: true, message: 'Car saved' };
  });
}

export async function setVehicleStatusAction(slug: string, vehicleId: string, status: 'available' | 'maintenance' | 'out_of_service' | 'retired'): Promise<ActionResult> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'catalog.manage');
    await setVehicleStatus(db, ctx.tenant.id, ctx.actor, vehicleId, status);
    revalidatePath(`/${slug}/fleet`);
    return { ok: true };
  });
}

export async function saveRatePlanAction(
  slug: string,
  raw: { code: string; name: string; classId: string; daily: string; weekly?: string; monthly?: string; hourly?: string; kmPerDay?: string; kmPerMonth?: string; excessPerKm?: string; minDays?: string },
): Promise<ActionResult> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'catalog.manage');
    const cur = ctx.tenant.currency;
    const int = (v?: string) => (v?.trim() ? Number(v) : null);
    await upsertRatePlan(db, ctx.tenant.id, ctx.actor, {
      code: raw.code,
      name: raw.name,
      classId: raw.classId,
      daily: req(raw.daily, cur, 'Daily rate'),
      weekly: minor(raw.weekly, cur),
      monthly: minor(raw.monthly, cur),
      hourly: minor(raw.hourly, cur),
      kmPerDay: int(raw.kmPerDay),
      kmPerMonth: int(raw.kmPerMonth),
      excessPerKm: minor(raw.excessPerKm, cur) ?? 0,
      minDays: int(raw.minDays) ?? 1,
    });
    revalidatePath(`/${slug}/fleet/rates`);
    return { ok: true, message: `${raw.code.toUpperCase()} saved` };
  });
}

export async function saveExtraAction(slug: string, raw: { code: string; label: string; price: string; per: 'day' | 'rental'; capPerUnit?: string; stock?: string }): Promise<ActionResult> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'catalog.manage');
    const cur = ctx.tenant.currency;
    await upsertExtra(db, ctx.tenant.id, ctx.actor, { code: raw.code, label: raw.label, price: req(raw.price, cur, 'Price'), per: raw.per, capPerUnit: minor(raw.capPerUnit, cur), stock: raw.stock?.trim() ? Number(raw.stock) : null });
    revalidatePath(`/${slug}/fleet/rates`);
    return { ok: true, message: `${raw.label} saved` };
  });
}

export async function saveProtectionAction(slug: string, raw: { code: string; label: string; perDay: string; excess?: string }): Promise<ActionResult> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'catalog.manage');
    const cur = ctx.tenant.currency;
    await upsertProtection(db, ctx.tenant.id, ctx.actor, { code: raw.code, label: raw.label, perDay: req(raw.perDay, cur, 'Price per day'), excess: minor(raw.excess, cur) });
    revalidatePath(`/${slug}/fleet/rates`);
    return { ok: true, message: `${raw.label} saved` };
  });
}

/** Change one car rental setting for the whole business (draft, then published at once). */
export async function saveCarsSettingAction(slug: string, raw: { key: string; value: string }): Promise<ActionResult> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'rules.manage');
    const def = carsSettings.get(raw.key);
    if (!def) return { ok: false, error: 'Unknown setting.' };
    const cur = ctx.tenant.currency;
    const text = raw.value.trim();
    // Values come from the screen as text; convert by the setting's declared unit.
    const unit = SETTING_UNITS[def.key] ?? 'number';
    let value: unknown;
    if (unit === 'boolean') value = text === 'true';
    else if (unit === 'choice') value = text;
    else if (unit === 'money') value = text === '' ? 0 : parseMajor(text, cur).amount;
    else if (unit === 'percent_bp') {
      const pct = Number(text || '0');
      if (!Number.isFinite(pct)) throw new FieldError('Enter a percentage, like 5');
      value = Math.round(pct * 100);
    } else if (text === '') value = def.default === null ? null : 0;
    else {
      const n = Number(text);
      if (!Number.isInteger(n)) throw new FieldError('Enter a whole number');
      value = n;
    }
    const country = (ctx.tenant.country in COUNTRY_PACKS ? COUNTRY_PACKS[ctx.tenant.country as CountryCode].values[def.key] : undefined);
    const draft = await saveSettingDraft(db, ctx.tenant.id, { ...ctx.actor, role: ctx.role }, carsSettings, { key: def.key, level: 'workspace', value }, country);
    await publishSettingDrafts(db, ctx.tenant.id, ctx.actor, [draft.id]);
    revalidatePath(`/${slug}/settings/cars`);
    return { ok: true, message: `${def.label} saved` };
  });
}

export type BenchResult = {
  className: string;
  decision: 'allow' | 'approval' | 'deny';
  /** Booking mode: cars of the class still free for these dates. */
  free: number | null;
  days: number;
  lateHours: number;
  blocks: string;
  includedKm: number | null;
  lines: { label: string; amount: string; kind: string }[];
  subtotal: string;
  discount: string;
  tax: string;
  total: string;
  deposit: string;
  taxInclusive: boolean;
  denies: string[];
  approvals: string[];
  requirements: { label: string; by: string; who: string }[];
  warnings: string[];
  fired: string[];
  unknownFacts: string[];
  snapshotHash: string;
  provenance: { key: string; label: string; value: string; source: string }[];
};

/** Rule test bench: price and check a sample booking against the published settings and rules. */
export async function testBenchAction(slug: string, raw: unknown): Promise<ActionResult<BenchResult>> {
  return guarded(async () => {
    const ctx = await requireView(slug, 'orders.view');
    // The counter asks in booking mode: the same date rules as Hold car, and how many cars are free (AM-01..AM-03).
    const booking = !!(raw as { mode?: string } | null)?.mode && (raw as { mode?: string }).mode === 'booking';
    const { mode: _mode, ...input } = (raw ?? {}) as Record<string, unknown>;
    let free: number | null = null;
    if (booking) {
      const p = periodProblem(new Date(String(input.pickupAt)), new Date(String(input.returnAt)));
      if (p) return { ok: false, error: p.message };
    }
    const r = await quoteFromStore(db, ctx.tenant.id, input as never);
    if (booking) free = await classFreeCount(db, ctx.tenant.id, String(input.classId), new Date(String(input.pickupAt)), new Date(String(input.returnAt)));
    const loc = ctx.tenant.locale;
    const fm = (m: { amount: number; currency: string }) => format(money(m.amount, m.currency), loc);
    const who = (s: { kind: string; index?: number }) => (s.kind === 'driver' ? `Driver ${(s.index ?? 0) + 1}` : 'Booking');
    const b = r.quote.blocks;
    const blocks = [b.months && `${b.months} mo`, b.weeks && `${b.weeks} wk`, b.days && `${b.days} d`].filter(Boolean).join(' + ');
    const shown = ['cars.deposit_amount', 'cars.min_driver_age', 'cars.young_driver_age', 'cars.km_per_day', 'cars.grace_minutes', 'cars.deposit_release_days', 'cars.vat_bp', 'cars.prices_include_vat'];
    const labelFor = (k: string) => (k === 'cars.vat_bp' ? 'VAT' : carsSettings.get(k)!.label);
    return {
      ok: true,
      data: {
        className: r.className,
        decision: r.outcome.decision,
        free,
        days: r.quote.length.days,
        lateHours: r.quote.length.lateHours,
        blocks,
        includedKm: r.quote.includedKm,
        lines: r.quote.lines.map((l) => ({ label: l.label, amount: fm(l.amount), kind: l.kind })),
        subtotal: fm(r.quote.subtotal),
        discount: fm(r.quote.discount),
        tax: fm(r.quote.tax),
        total: fm(r.quote.total),
        deposit: fm(r.quote.deposit),
        taxInclusive: r.quote.taxInclusive,
        denies: r.outcome.denies.map((d) => `${who(d.subject)}: ${d.reason}`),
        approvals: r.outcome.approvals.map((a) => `${who(a.subject)}: ${a.reason}${a.role ? ` (${a.role})` : ''}`),
        requirements: r.outcome.requirements.map((q) => ({ label: q.label ?? q.key, by: q.by === 'confirm' ? 'by Confirm' : 'by hand-over', who: who(q.subject) })),
        warnings: r.outcome.warnings.map((w) => w.message),
        fired: r.outcome.fired,
        unknownFacts: r.outcome.unknownFacts,
        snapshotHash: r.snapshot.hash.slice(0, 12),
        provenance: shown.map((k) => {
          const def = carsSettings.get(k)!;
          const v = r.settings[k];
          const p = r.provenance[k]!;
          const isMoney = k.endsWith('_amount');
          const value = v === null ? 'Unlimited' : isMoney ? fm({ amount: v as number, currency: ctx.tenant.currency }) : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : k === 'cars.vat_bp' ? percentLabel(v as number) : String(v);
          return { key: k, label: labelFor(k), value, source: `${p.level.replace('_', ' ')}${p.refLabel ? ` ${p.refLabel}` : ''}${p.clamped ? ' (legal cap)' : ''}` };
        }),
      },
    };
  });
}

// --- reservations ---------------------------------------------------------------------------------

/** Gate A: hold a car for a customer (counter booking). Returns the reservation id and number. */
export async function holdReservationAction(slug: string, raw: unknown): Promise<ActionResult<{ id: string; number: string; risk: string; decision: string }>> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'orders.create');
    const r = await holdReservation(db, ctx.tenant.id, ctx.actor, raw as never);
    revalidatePath(`/${slug}/reservations`);
    return { ok: true, data: { id: r.id, number: r.number, risk: r.risk.decision, decision: r.decision } };
  });
}

/** Gate B: confirm, or send to the approvals inbox when a rule or the risk check needs a person. */
export async function confirmReservationAction(slug: string, id: string): Promise<ActionResult<{ status: string; reasons?: string[]; invoice?: string }>> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'orders.create');
    const r = await confirmReservation(db, ctx.tenant.id, ctx.actor, id);
    revalidatePath(`/${slug}/reservations`, 'layout');
    revalidatePath(`/${slug}/approvals`);
    revalidatePath(`/${slug}/reservations/${id}`);
    return { ok: true, data: { status: r.status, reasons: 'reasons' in r ? r.reasons : undefined, invoice: 'invoiceNumber' in r ? r.invoiceNumber : undefined } };
  });
}

export async function cancelReservationAction(slug: string, id: string, reason: string): Promise<ActionResult> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'orders.create');
    const r = await cancelReservation(db, ctx.tenant.id, ctx.actor, id, reason.trim().slice(0, 300));
    revalidatePath(`/${slug}/reservations`);
    revalidatePath(`/${slug}/reservations/${id}`);
    return { ok: true, message: r.creditNote ? `Booking cancelled · credit note ${r.creditNote}` : 'Booking cancelled' };
  });
}

/** Impact preview: how many of the last 30 days' bookings a proposed business-wide value would change. */
export async function previewImpactAction(slug: string, raw: { key: string; value: string }): Promise<ActionResult<{ checked: number; affected: number }>> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'rules.manage');
    const def = carsSettings.get(raw.key);
    if (!def) return { ok: false, error: 'Unknown setting.' };
    const unit = SETTING_UNITS[def.key] ?? 'number';
    const text = raw.value.trim();
    const value = unit === 'boolean' ? text === 'true' : unit === 'choice' ? text : unit === 'money' ? (text === '' ? 0 : parseMajor(text, ctx.tenant.currency).amount) : unit === 'percent_bp' ? Math.round(Number(text || '0') * 100) : text === '' ? (def.default === null ? null : 0) : Number(text);
    const parsed = def.schema.safeParse(value);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid value' };
    const r = await previewSettingImpact(db, ctx.tenant.id, def.key, parsed.data);
    return { ok: true, data: { checked: r.checked, affected: r.affected } };
  });
}

export type ChangePreview = { needsApproval: string[] | null; changes: string[]; previousTotal: string; total: string; difference: string; more: boolean; less: boolean; lines: { label: string; amount: string }[]; deposit: string; warnings: string[] };

/** Change a booking, or preview the change (`dryRun`): new price, and whether a car is free for it. */
export async function changeReservationAction(slug: string, id: string, raw: unknown, dryRun: boolean): Promise<ActionResult<{ preview: ChangePreview; invoice?: string | null; approval?: string | null }>> {
  return guarded(async (): Promise<ActionResult<{ preview: ChangePreview; invoice?: string | null; approval?: string | null }>> => {
    const ctx = await requirePermission(slug, 'orders.create');
    if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: 'Booking not found.' };
    // viaApproval is set only by the approvals inbox, never from a form.
    const r = await modifyReservation(db, ctx.tenant.id, ctx.actor, id, { ...(raw as object), dryRun, viaApproval: false } as never);
    const fm = (n: number) => format(money(n, r.preview.currency), ctx.tenant.locale);
    const diff = r.preview.total - r.preview.previousTotal;
    const preview: ChangePreview = {
      needsApproval: r.preview.needsApproval, changes: r.preview.changes, previousTotal: fm(r.preview.previousTotal), total: fm(r.preview.total), difference: fm(Math.abs(diff)), more: diff > 0, less: diff < 0,
      lines: r.preview.lines.map((l) => ({ label: l.label, amount: fm(l.amount) })), deposit: fm(r.preview.deposit), warnings: r.preview.warnings,
    };
    if (!dryRun) {
      revalidatePath(`/${slug}/reservations`, 'layout');
      revalidatePath(`/${slug}/approvals`);
      if (!r.saved) return { ok: true, data: { preview, invoice: null, approval: 'approvalNumber' in r ? r.approvalNumber : null }, message: 'Sent for approval' };
      return { ok: true, data: { preview, invoice: r.invoiceNumber ?? null, approval: null }, message: 'Booking changed' };
    }
    return { ok: true, data: { preview, invoice: null } };
  });
}

// --- car photos ---------------------------------------------------------------------------------------

/** Add photos to a car (form field "photos", several files). */
export async function addVehiclePhotosAction(slug: string, vehicleId: string, fd: FormData): Promise<ActionResult> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'catalog.manage');
    const files = (await Promise.all(fd.getAll('photos').map((f) => readUpload(f)))).filter((f): f is NonNullable<typeof f> => !!f);
    await addVehiclePhotos(db, ctx.tenant.id, ctx.actor, vehicleId, files);
    revalidatePath(`/${slug}/fleet`, 'layout');
    return { ok: true, message: files.length === 1 ? 'Photo added' : `${files.length} photos added` };
  });
}

export async function removeVehiclePhotoAction(slug: string, vehicleId: string, fileId: string): Promise<ActionResult> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'catalog.manage');
    await removeVehiclePhoto(db, ctx.tenant.id, ctx.actor, vehicleId, fileId);
    revalidatePath(`/${slug}/fleet`, 'layout');
    return { ok: true, message: 'Photo removed' };
  });
}

export async function coverVehiclePhotoAction(slug: string, vehicleId: string, fileId: string): Promise<ActionResult> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'catalog.manage');
    await coverVehiclePhoto(db, ctx.tenant.id, ctx.actor, vehicleId, fileId);
    revalidatePath(`/${slug}/fleet`, 'layout');
    return { ok: true, message: 'Cover photo set' };
  });
}

/** Use a car's photo for every car of the same model that has no photo of its own. */
export async function useAsModelPhotoAction(slug: string, vehicleId: string, fileId: string | null): Promise<ActionResult> {
  return guarded(async () => {
    const ctx = await requirePermission(slug, 'catalog.manage');
    await useAsModelPhoto(db, ctx.tenant.id, ctx.actor, vehicleId, fileId);
    revalidatePath(`/${slug}/fleet`, 'layout');
    return { ok: true, message: fileId ? 'Used for every car of this model without its own photo' : 'Model photo removed' };
  });
}
