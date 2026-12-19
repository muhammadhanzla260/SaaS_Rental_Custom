/**
 * Fleet, catalog and quoting against the database (server only). Every function runs inside
 * withTenant, so row-level security limits it to one workspace.
 */
import { and, asc, eq, gt, ilike, isNull, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { schema, withTenant, type Db, type Tx } from '@rental/db';
import { audit, loadPublishedRules, loadSettingLayers, OrgError, type Actor } from '@rental/platform';
import { quoteBooking, type BookingQuote } from '../domain/booking-quote';
import { PRESETS } from '../domain/presets';
import type { Extra, Protection, RatePlan } from '../domain/pricing';
import { carsSettings, COUNTRY_PACKS, SETTING_UNITS, type CountryCode } from '../domain/settings';
import {
  classInput, extraInput, modelInput, protectionInput, ratePlanInput, testBenchInput, vehicleInput,
  type ClassInput, type ExtraInput, type ModelInput, type ProtectionInput, type RatePlanInput, type TestBenchInput, type VehicleInput,
} from '../contract/inputs';
import { deliveryZones, extras, protectionPlans, ratePlans, vehicleClasses, vehicleModels, vehicles } from './schema';

const pgCode = (e: unknown): string | undefined => (e as { cause?: { code?: string }; code?: string })?.cause?.code ?? (e as { code?: string })?.code;

function invalid(message: string): never {
  throw new OrgError(message, 'invalid');
}

/** Turn unique-violation errors into a friendly message. */
async function friendly<T>(p: Promise<T>, what: string): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (pgCode(e) === '23505') throw new OrgError(`${what} already exists.`, 'conflict');
    if (pgCode(e) === '23503') throw new OrgError(`${what} refers to something that does not exist or is still in use.`, 'invalid');
    throw e;
  }
}

// --- workspace ------------------------------------------------------------------------------------

export async function workspaceCars(tx: Tx): Promise<{ enabled: boolean; country: CountryCode | null; currency: string }> {
  const [t] = (await tx.execute(sql`select verticals, country, currency from tenants where id = app_current_tenant()`)) as unknown as [{ verticals: string[]; country: string; currency: string }];
  const country = (t.country in COUNTRY_PACKS ? t.country : null) as CountryCode | null;
  return { enabled: t.verticals.includes('cars'), country, currency: t.currency };
}

export async function carsEnabled(db: Db, tenantId: string) {
  return withTenant(db, tenantId, workspaceCars);
}

// --- classes, models, vehicles -----------------------------------------------------------------------

export async function listClasses(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx
      .select({
        id: vehicleClasses.id,
        code: vehicleClasses.code,
        name: vehicleClasses.name,
        example: vehicleClasses.example,
        bookedAs: vehicleClasses.bookedAs,
        active: vehicleClasses.active,
        sort: vehicleClasses.sort,
        // Outer columns written qualified: inside a subquery drizzle would render them as a bare "id".
        vehicles: sql<number>`(select count(*)::int from cars.vehicles v where v.tenant_id = vehicle_classes.tenant_id and v.class_id = vehicle_classes.id and v.status <> 'retired')`,
        available: sql<number>`(select count(*)::int from cars.vehicles v where v.tenant_id = vehicle_classes.tenant_id and v.class_id = vehicle_classes.id and v.status = 'available')`,
      })
      .from(vehicleClasses)
      .orderBy(asc(vehicleClasses.sort), asc(vehicleClasses.code));
    return rows;
  });
}

export async function createClass(db: Db, tenantId: string, actor: Actor, raw: ClassInput) {
  const v = classInput.parse(raw);
  return withTenant(db, tenantId, async (tx) => {
    const [row] = await friendly(tx.insert(vehicleClasses).values({ tenantId, ...v }).returning(), `Class ${v.code}`);
    await audit(tx, tenantId, actor, { type: 'cars.class', id: row!.id }, 'cars.class_created', v);
    return row!;
  });
}

export async function listModels(db: Db, tenantId: string) {
  return withTenant(db, tenantId, (tx) => tx.select().from(vehicleModels).orderBy(asc(vehicleModels.make), asc(vehicleModels.model)));
}

export async function createModel(db: Db, tenantId: string, actor: Actor, raw: ModelInput) {
  const v = modelInput.parse(raw);
  return withTenant(db, tenantId, async (tx) => {
    const [row] = await friendly(tx.insert(vehicleModels).values({ tenantId, ...v }).returning(), `${v.make} ${v.model}`);
    await audit(tx, tenantId, actor, { type: 'cars.model', id: row!.id }, 'cars.model_created', v);
    return row!;
  });
}

type ModelSpec = { modelId?: string; make?: string | null; model?: string | null; classId?: string; seats?: number | null; doors?: number | null; transmission?: 'automatic' | 'manual' | null; fuel?: 'petrol' | 'diesel' | 'hybrid' | 'electric' | null };

/** Find the model by make + model (case-insensitive) or create it under the class. */
async function modelFor(tx: Tx, tenantId: string, v: ModelSpec): Promise<{ id: string; classId: string }> {
  if (v.modelId) {
    const [m] = await tx.select({ id: vehicleModels.id, classId: vehicleModels.classId }).from(vehicleModels).where(eq(vehicleModels.id, v.modelId)).limit(1);
    if (!m) invalid('Pick a model.');
    return m;
  }
  const [cls] = await tx.select({ id: vehicleClasses.id }).from(vehicleClasses).where(eq(vehicleClasses.id, v.classId!)).limit(1);
  if (!cls) invalid('Pick a class.');
  const [found] = await tx
    .select({ id: vehicleModels.id, classId: vehicleModels.classId })
    .from(vehicleModels)
    .where(sql`lower(${vehicleModels.make}) = lower(${v.make}) and lower(${vehicleModels.model}) = lower(${v.model})`)
    .limit(1);
  if (found) return found;
  const [created] = await tx
    .insert(vehicleModels)
    .values({ tenantId, classId: cls.id, make: v.make!, model: v.model!, seats: v.seats ?? 5, doors: v.doors ?? 4, transmission: v.transmission ?? 'automatic', fuel: v.fuel ?? 'petrol' })
    .returning({ id: vehicleModels.id, classId: vehicleModels.classId });
  return created!;
}

export async function createVehicle(db: Db, tenantId: string, actor: Actor, raw: VehicleInput) {
  const v = vehicleInput.parse(raw);
  return withTenant(db, tenantId, async (tx) => {
    const model = await modelFor(tx, tenantId, v);
    const { modelId: _m, make: _mk, model: _md, classId: _c, ...rest } = v;
    // A class picked on the form wins (the same model can sit in different classes per car).
    const [row] = await friendly(tx.insert(vehicles).values({ tenantId, ...rest, modelId: model.id, classId: v.classId ?? model.classId }).returning(), `A car with plate ${v.plateCode ? `${v.plateCode} ` : ''}${v.plate}`);
    await audit(tx, tenantId, actor, { type: 'cars.vehicle', id: row!.id }, 'cars.vehicle_added', { plate: v.plate, make: v.make, model: v.model, ownership: v.ownership });
    return row!;
  });
}

/** Edit a car (every field on the form; the model is found or created from make + model). */
export async function updateVehicle(db: Db, tenantId: string, actor: Actor, vehicleId: string, raw: VehicleInput) {
  const v = vehicleInput.parse(raw);
  return withTenant(db, tenantId, async (tx) => {
    const [before] = await tx.select().from(vehicles).where(eq(vehicles.id, vehicleId)).limit(1);
    if (!before) throw new OrgError('Car not found.', 'not_found');
    const model = await modelFor(tx, tenantId, v);
    const { modelId: _m, make: _mk, model: _md, classId: _c, ...rest } = v;
    const [row] = await friendly(tx.update(vehicles).set({ ...rest, modelId: model.id, classId: v.classId ?? model.classId }).where(eq(vehicles.id, vehicleId)).returning(), `A car with plate ${v.plate}`);
    const changed = Object.fromEntries(Object.entries(rest).filter(([k, val]) => JSON.stringify((before as Record<string, unknown>)[k] ?? null) !== JSON.stringify(val ?? null)));
    await audit(tx, tenantId, actor, { type: 'cars.vehicle', id: vehicleId }, 'cars.vehicle_updated', changed);
    return row!;
  });
}

/** One car with its make, model and class, for the car page. */
export async function getVehicle(db: Db, tenantId: string, vehicleId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [row] = await tx
      .select({ v: vehicles, make: vehicleModels.make, model: vehicleModels.model, className: vehicleClasses.name, modelPhoto: vehicleModels.photoFileId })
      .from(vehicles)
      .innerJoin(vehicleModels, and(eq(vehicleModels.tenantId, vehicles.tenantId), eq(vehicleModels.id, vehicles.modelId)))
      .innerJoin(vehicleClasses, and(eq(vehicleClasses.tenantId, vehicles.tenantId), eq(vehicleClasses.id, vehicles.classId)))
      .where(eq(vehicles.id, vehicleId))
      .limit(1);
    if (!row) throw new OrgError('Car not found.', 'not_found');
    return { ...row.v, make: row.make, model: row.model, className: row.className, modelPhoto: row.modelPhoto };
  });
}

/** Cars whose registration or insurance runs out within `days` (or already has). */
export async function expiringDocuments(db: Db, tenantId: string, days = 30) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = (await tx.execute(sql`
      select v.id, v.plate, v.plate_code, m.make, m.model, v.registration_expiry::text as registration_expiry, v.insurance_expiry::text as insurance_expiry
      from cars.vehicles v join cars.vehicle_models m on m.tenant_id = v.tenant_id and m.id = v.model_id
      where v.status <> 'retired' and (v.registration_expiry <= current_date + ${days}::int or v.insurance_expiry <= current_date + ${days}::int)
      order by least(coalesce(v.registration_expiry, 'infinity'::date), coalesce(v.insurance_expiry, 'infinity'::date))`)) as unknown as {
      id: string; plate: string; plate_code: string | null; make: string; model: string; registration_expiry: string | null; insurance_expiry: string | null;
    }[];
    return rows;
  });
}

export async function setVehicleStatus(db: Db, tenantId: string, actor: Actor, vehicleId: string, status: 'available' | 'maintenance' | 'out_of_service' | 'retired') {
  return withTenant(db, tenantId, async (tx) => {
    const [before] = await tx.select({ status: vehicles.status }).from(vehicles).where(eq(vehicles.id, vehicleId)).limit(1);
    if (!before) throw new OrgError('Car not found.', 'not_found');
    const [row] = await tx.update(vehicles).set({ status }).where(eq(vehicles.id, vehicleId)).returning();
    await audit(tx, tenantId, actor, { type: 'cars.vehicle', id: vehicleId }, 'cars.vehicle_status', { from: before.status, to: status });
    return row!;
  });
}

export type VehicleRow = {
  id: string;
  plate: string;
  plateEmirate: string | null;
  vin: string | null;
  status: string;
  ownership: string;
  odometerKm: number;
  year: number | null;
  colour: string | null;
  classCode: string;
  className: string;
  make: string;
  model: string;
  locationId: string;
  bodyType: string | null;
  /** Photo file ids, the first is the cover. */
  photos: string[];
  /** The model's photo, for cars without their own. */
  modelPhoto: string | null;
};

/** Keyset-paged fleet list (finding W9: no 200-row ceiling), searchable by plate, VIN, make or model. */
export async function listVehicles(db: Db, tenantId: string, opts: { q?: string; classId?: string; status?: string; after?: { plate: string; id: string } | null; limit?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  return withTenant(db, tenantId, async (tx) => {
    const conds = [];
    if (opts.classId) conds.push(eq(vehicles.classId, opts.classId));
    if (opts.status) conds.push(eq(vehicles.status, opts.status as never));
    if (opts.q?.trim()) {
      const q = `%${opts.q.trim().replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      conds.push(or(ilike(vehicles.plate, q), ilike(vehicles.vin, q), ilike(vehicleModels.make, q), ilike(vehicleModels.model, q))!);
    }
    if (opts.after) conds.push(or(gt(vehicles.plate, opts.after.plate), and(eq(vehicles.plate, opts.after.plate), gt(vehicles.id, opts.after.id)))!);
    const rows: VehicleRow[] = await tx
      .select({
        id: vehicles.id,
        plate: vehicles.plate,
        plateEmirate: vehicles.plateEmirate,
        vin: vehicles.vin,
        status: vehicles.status,
        ownership: vehicles.ownership,
        odometerKm: vehicles.odometerKm,
        year: vehicles.year,
        colour: vehicles.colour,
        classCode: vehicleClasses.code,
        className: vehicleClasses.name,
        make: vehicleModels.make,
        model: vehicleModels.model,
        locationId: vehicles.homeLocationId,
        bodyType: vehicles.bodyType,
        photos: vehicles.photos,
        modelPhoto: vehicleModels.photoFileId,
      })
      .from(vehicles)
      .innerJoin(vehicleModels, and(eq(vehicleModels.tenantId, vehicles.tenantId), eq(vehicleModels.id, vehicles.modelId)))
      .innerJoin(vehicleClasses, and(eq(vehicleClasses.tenantId, vehicles.tenantId), eq(vehicleClasses.id, vehicles.classId)))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(asc(vehicles.plate), asc(vehicles.id))
      .limit(limit + 1);
    const more = rows.length > limit;
    const page = more ? rows.slice(0, limit) : rows;
    const last = page.at(-1);
    return { rows: page, next: more && last ? { plate: last.plate, id: last.id } : null };
  });
}

// --- rates, extras, protection ---------------------------------------------------------------------

export async function listRatePlans(db: Db, tenantId: string) {
  return withTenant(db, tenantId, (tx) => tx.select().from(ratePlans).orderBy(asc(ratePlans.code)));
}

/** Create a rate plan, or replace the active plan for the same class and branch. */
export async function upsertRatePlan(db: Db, tenantId: string, actor: Actor, raw: RatePlanInput) {
  const v = ratePlanInput.parse(raw);
  return withTenant(db, tenantId, async (tx) => {
    const sameScope = and(eq(ratePlans.classId, v.classId), v.locationId ? eq(ratePlans.locationId, v.locationId) : isNull(ratePlans.locationId), eq(ratePlans.active, true));
    const [existing] = await tx.select().from(ratePlans).where(sameScope).limit(1);
    const values = { ...v, locationId: v.locationId ?? null };
    const [row] = existing
      ? await friendly(tx.update(ratePlans).set(values).where(eq(ratePlans.id, existing.id)).returning(), `Rate plan ${v.code}`)
      : await friendly(tx.insert(ratePlans).values({ tenantId, ...values }).returning(), `Rate plan ${v.code}`);
    await audit(tx, tenantId, actor, { type: 'cars.rate_plan', id: row!.id }, existing ? 'cars.rate_plan_updated' : 'cars.rate_plan_created', v);
    return row!;
  });
}

export async function listExtras(db: Db, tenantId: string) {
  return withTenant(db, tenantId, (tx) => tx.select().from(extras).orderBy(asc(extras.code)));
}

export async function upsertExtra(db: Db, tenantId: string, actor: Actor, raw: ExtraInput) {
  const v = extraInput.parse(raw);
  return withTenant(db, tenantId, async (tx) => {
    const [row] = await tx.insert(extras).values({ tenantId, ...v }).onConflictDoUpdate({ target: [extras.tenantId, extras.code], targetWhere: undefined, set: v }).returning();
    await audit(tx, tenantId, actor, { type: 'cars.extra', id: row!.id }, 'cars.extra_saved', v);
    return row!;
  });
}

export async function listProtection(db: Db, tenantId: string) {
  return withTenant(db, tenantId, (tx) => tx.select().from(protectionPlans).orderBy(asc(protectionPlans.code)));
}

export async function upsertProtection(db: Db, tenantId: string, actor: Actor, raw: ProtectionInput) {
  const v = protectionInput.parse(raw);
  return withTenant(db, tenantId, async (tx) => {
    const [row] = await tx.insert(protectionPlans).values({ tenantId, ...v }).onConflictDoUpdate({ target: [protectionPlans.tenantId, protectionPlans.code], set: v }).returning();
    await audit(tx, tenantId, actor, { type: 'cars.protection', id: row!.id }, 'cars.protection_saved', v);
    return row!;
  });
}

export async function listDeliveryZones(db: Db, tenantId: string) {
  return withTenant(db, tenantId, (tx) => tx.select().from(deliveryZones).orderBy(asc(deliveryZones.name)));
}

// --- presets -----------------------------------------------------------------------------------------

/**
 * Onboarding: "We rent cars". Applies the starting preset for the workspace's country (classes, rate
 * plans, extras, settings and rules) the first time; a workspace that already has car classes, or whose
 * country has no preset yet, just gets car rental switched on. Safe to call again.
 */
export async function startCarRental(db: Db, tenantId: string, actor: Actor & { role: string }) {
  const { has, country, currency } = await withTenant(db, tenantId, async (tx) => {
    const ws = await workspaceCars(tx);
    const [c] = (await tx.execute(sql`select exists (select 1 from cars.vehicle_classes) as has`)) as unknown as [{ has: boolean }];
    return { has: c.has, country: ws.country, currency: ws.currency };
  });
  const preset = Object.values(PRESETS).find((p) => p.country === country && p.currency === currency) ?? null;
  if (!has && preset) {
    await applyPreset(db, tenantId, actor, preset.code);
    return { preset: preset.name };
  }
  if (actor.role !== 'owner' && actor.role !== 'admin') throw new OrgError('Only owners and admins can switch on car rental.', 'forbidden');
  await withTenant(db, tenantId, async (tx) => {
    const [ev] = (await tx.execute(sql`select (exists (select 1 from products where tenant_id = ${tenantId}) or exists (select 1 from orders where tenant_id = ${tenantId} and vertical = 'events')) as has_events`)) as unknown as [{ has_events: boolean }];
    if (!ev.has_events) await tx.execute(sql`update tenants set verticals = array['cars'] where id = ${tenantId}`);
    else await tx.execute(sql`update tenants set verticals = (select array_agg(distinct v) from unnest(verticals || array['cars']) v) where id = ${tenantId}`);
    await audit(tx, tenantId, actor, { type: 'tenant', id: tenantId }, 'cars.enabled', { preset: null });
  });
  return { preset: null };
}

/**
 * Apply a preset in one transaction: switch the cars vertical on, add its classes (with a sample model),
 * rate plans, extras, protection, publish its settings at workspace and class level, and publish its
 * rules. Existing classes and codes are kept (a preset never overwrites what the business changed). Only
 * the first preset writes business-wide settings; a later one scopes them to its own classes.
 */
export async function applyPreset(db: Db, tenantId: string, actor: Actor & { role: string }, presetCode: string) {
  const preset = PRESETS[presetCode];
  if (!preset) throw new OrgError('Unknown preset.', 'not_found');
  if (actor.role !== 'owner' && actor.role !== 'admin') throw new OrgError('Only owners and admins can apply a preset.', 'forbidden');
  return withTenant(db, tenantId, async (tx) => {
    const ws = await workspaceCars(tx);
    if (ws.currency !== preset.currency) invalid(`This preset prices in ${preset.currency}; the workspace uses ${ws.currency}. Pick a preset for its country.`);
    // A business with no event products or orders becomes a car rental business only (no event screens);
    // one that already rents event equipment keeps both.
    const [ev] = (await tx.execute(sql`select (exists (select 1 from products where tenant_id = ${tenantId}) or exists (select 1 from orders where tenant_id = ${tenantId} and vertical = 'events')) as has_events`)) as unknown as [{ has_events: boolean }];
    if (!ws.enabled && !ev.has_events) await tx.execute(sql`update tenants set verticals = array['cars'] where id = ${tenantId}`);
    else await tx.execute(sql`update tenants set verticals = (select array_agg(distinct v) from unnest(verticals || array['cars']) v) where id = ${tenantId}`);
    const now = new Date();
    const added = { classes: 0, ratePlans: 0, extras: 0, protection: 0, settings: 0, rules: 0 };

    const publish = async (key: string, level: 'workspace' | 'vehicle_class', refId: string, value: unknown) => {
      const country = COUNTRY_PACKS[preset.country].values[key];
      const check = carsSettings.checkChange({ key, level, value, role: actor.role, countryValue: country });
      if (!check.ok) return; // e.g. a class-level value for a workspace-only setting: skipped, not forced
      const live = and(eq(schema.settingValues.key, key), eq(schema.settingValues.level, level), eq(schema.settingValues.refId, refId), eq(schema.settingValues.status, 'published'), isNull(schema.settingValues.supersededAt));
      const [existing] = await tx.select({ id: schema.settingValues.id }).from(schema.settingValues).where(live).limit(1);
      if (existing) return; // keep what the business set
      await tx.insert(schema.settingValues).values({ tenantId, key, level, refId, value: (check.value === null ? sql`'null'::jsonb` : check.value) as never, status: 'published', effectiveFrom: now, setByUserId: actor.userId ?? null, publishedByUserId: actor.userId ?? null, publishedAt: now, reason: `Preset: ${preset.name}` });
      added.settings++;
    };

    // The first preset sets the business-wide values. A preset added later (luxury on top of standard)
    // must not change other classes, so its business-wide values apply to its own classes only.
    const firstPreset = !ws.enabled;
    if (firstPreset) for (const [k, v] of Object.entries(preset.settings)) await publish(k, 'workspace', '', v);
    // What the business uses today for this preset's keys; a later preset only scopes values that differ.
    const current = new Map<string, unknown>();
    if (!firstPreset) {
      const layers = await loadSettingLayers(tx, Object.keys(preset.settings), {});
      for (const k of Object.keys(preset.settings)) {
        const countryValue = COUNTRY_PACKS[preset.country].values[k];
        current.set(k, carsSettings.resolve(k, [...(countryValue !== undefined ? [{ level: 'country' as const, value: countryValue }] : []), ...(layers[k] ?? [])]).value);
      }
    }

    for (const [i, c] of preset.classes.entries()) {
      let [cls] = await tx.select().from(vehicleClasses).where(eq(vehicleClasses.code, c.code)).limit(1);
      if (!cls) {
        [cls] = await tx.insert(vehicleClasses).values({ tenantId, code: c.code, name: c.name, example: c.example, bookedAs: c.bookedAs, sort: (i + 1) * 10 }).returning();
        added.classes++;
        // No models are invented from the example text: the business adds the models it really runs.
      }
      for (const [k, v] of Object.entries(c.settings)) await publish(k, 'vehicle_class', cls!.id, v);
      if (!firstPreset) for (const [k, v] of Object.entries(preset.settings)) if (JSON.stringify(current.get(k)) !== JSON.stringify(v)) await publish(k, 'vehicle_class', cls!.id, v);
      const [hasPlan] = await tx.select({ id: ratePlans.id }).from(ratePlans).where(and(eq(ratePlans.classId, cls!.id), isNull(ratePlans.locationId), eq(ratePlans.active, true))).limit(1);
      if (!hasPlan) {
        const p = c.ratePlan;
        await tx.insert(ratePlans).values({
          tenantId, code: p.code, name: `${c.name} standard`, classId: cls!.id, daily: p.daily, weekly: p.weekly ?? null, monthly: p.monthly ?? null, hourly: p.hourly ?? null,
          kmPerDay: p.kmPerDay ?? null, kmPerMonth: p.kmPerMonth ?? null, excessPerKm: p.excessPerKm ?? 0, minDays: p.minDays ?? 1,
        }).onConflictDoNothing();
        added.ratePlans++;
      }
    }
    for (const e of preset.extras) {
      const r = await tx.insert(extras).values({ tenantId, code: e.code, label: e.label, price: e.price, per: e.per, capPerUnit: e.capPerUnit ?? null, taxable: e.taxable ?? true }).onConflictDoNothing().returning();
      added.extras += r.length;
    }
    for (const p of preset.protection) {
      const r = await tx.insert(protectionPlans).values({ tenantId, code: p.code, label: p.label, perDay: p.perDay }).onConflictDoNothing().returning();
      added.protection += r.length;
    }
    for (const rule of preset.rules) {
      const [live] = await tx.select({ id: schema.ruleVersions.id }).from(schema.ruleVersions).where(and(eq(schema.ruleVersions.ruleId, rule.id), eq(schema.ruleVersions.status, 'published'), isNull(schema.ruleVersions.supersededAt))).limit(1);
      if (live) continue;
      const [{ v }] = (await tx.select({ v: sql<number>`coalesce(max(version), 0)::int` }).from(schema.ruleVersions).where(eq(schema.ruleVersions.ruleId, rule.id))) as [{ v: number }];
      await tx.insert(schema.ruleVersions).values({ tenantId, ruleId: rule.id, version: v + 1, code: rule.code, name: rule.name, definition: rule as never, status: 'published', effectiveFrom: now, createdByUserId: actor.userId ?? null, publishedByUserId: actor.userId ?? null, publishedAt: now });
      added.rules++;
    }
    await audit(tx, tenantId, actor, { type: 'tenant', id: tenantId }, 'cars.preset_applied', { preset: preset.code, ...added });
    return added;
  });
}

// --- quoting -----------------------------------------------------------------------------------------

/** The active plan for a class at a branch (a branch plan beats the workspace plan). */
async function planFor(tx: Tx, classId: string, locationId: string, currency: string): Promise<RatePlan | null> {
  const rows = await tx
    .select()
    .from(ratePlans)
    .where(and(eq(ratePlans.classId, classId), eq(ratePlans.active, true), or(isNull(ratePlans.locationId), eq(ratePlans.locationId, locationId))))
    .orderBy(sql`${ratePlans.locationId} is null`);
  const p = rows[0];
  if (!p) return null;
  return { code: p.code, currency: p.currency ?? currency, daily: p.daily, weekly: p.weekly, monthly: p.monthly, hourly: p.hourly, kmPerDay: p.kmPerDay ?? undefined, kmPerMonth: p.kmPerMonth ?? undefined, excessPerKm: p.excessPerKm, minDays: p.minDays };
}

/**
 * Quote a booking from stored data: the class's plan, the workspace's published settings and rules,
 * extras and protection by code. Powers the rule test bench now and the booking flow in C2.
 */
export async function quoteFromStore(db: Db, tenantId: string, raw: TestBenchInput): Promise<BookingQuote & { className: string }> {
  const v = testBenchInput.parse(raw);
  return withTenant(db, tenantId, (tx) => priceInTx(tx, v));
}

export type PricedBooking = BookingQuote & { className: string; classCode: string; plan: RatePlan; currency: string; luxury: boolean };

/** Price a booking inside the caller's transaction (used by quotes, holds and confirms). */
export async function priceInTx(tx: Tx, v: z.output<typeof testBenchInput>, overrides: Record<string, unknown> = {}): Promise<PricedBooking> {
  {
    const ws = await workspaceCars(tx);
    if (!ws.country) invalid('Car rental settings are available for the UAE, Qatar, Oman and the US.');
    const [cls] = await tx.select().from(vehicleClasses).where(eq(vehicleClasses.id, v.classId)).limit(1);
    if (!cls) throw new OrgError('Class not found.', 'not_found');
    const plan = await planFor(tx, cls.id, v.locationId, ws.currency);
    if (!plan) invalid(`${cls.name} has no active rate plan.`);
    const keys = carsSettings.list().map((d) => d.key);
    const layers = await loadSettingLayers(tx, keys, { branch: v.locationId, vehicle_class: cls.id });
    for (const list of Object.values(layers)) for (const l of list) if (l.level === 'vehicle_class') l.refLabel = cls.name;
    // "What if" values (impact preview): replace the business-wide layer for these keys.
    for (const [k, value] of Object.entries(overrides)) layers[k] = [...(layers[k] ?? []).filter((l) => l.level !== 'workspace'), { level: 'workspace', value, setBy: 'preview' }];
    const rules = await loadPublishedRules(tx);
    const extraRows = v.extras.length ? await tx.select().from(extras).where(eq(extras.active, true)) : [];
    const chosen: Extra[] = v.extras.flatMap((x) => {
      const e = extraRows.find((r) => r.code === x.code);
      return e ? [{ code: e.code, label: e.label, price: e.price, per: e.per, capPerUnit: e.capPerUnit, taxable: e.taxable, quantity: x.quantity }] : [];
    });
    let protection: Protection | null = null;
    if (v.protection) {
      const [p] = await tx.select().from(protectionPlans).where(and(eq(protectionPlans.code, v.protection), eq(protectionPlans.active, true))).limit(1);
      if (p) protection = { code: p.code, label: p.label, perDay: p.perDay };
    }
    const q = quoteBooking({
      country: ws.country,
      plan,
      vehicle: { classCode: cls.code },
      pickupAt: v.pickupAt,
      returnAt: v.returnAt,
      pickupKind: v.pickupKind,
      channel: v.channel,
      drivers: v.drivers,
      extras: chosen,
      protection,
      discountBp: v.discountBp || undefined,
      layers,
      rules,
      stage: v.stage,
    });
    return { ...q, className: cls.name, classCode: cls.code, plan, currency: ws.currency, luxury: cls.bookedAs === 'vehicle' || ['LUX', 'SPORT', 'EXOTIC'].includes(cls.code) };
  }
}

// --- settings screen -------------------------------------------------------------------------------

export type SettingView = {
  key: string;
  label: string;
  description: string;
  value: unknown;
  level: string;
  setBy?: string;
  clamped: boolean;
  countryValue: unknown;
  legal: 'higher' | 'lower' | 'subset' | 'true' | null;
  workspaceEditable: boolean;
  kind: 'money' | 'number' | 'nullable_number' | 'boolean' | 'choice' | 'percent_bp';
  unit: string;
  choices: string[];
};

/** Every car rental setting as resolved for the whole business, with where it came from. */
export async function carsSettingsView(db: Db, tenantId: string): Promise<{ country: CountryCode | null; currency: string; settings: SettingView[]; rules: { ruleId: string; code: string; name: string; version: number }[] }> {
  return withTenant(db, tenantId, async (tx) => {
    const ws = await workspaceCars(tx);
    const defs = carsSettings.list();
    const layers = await loadSettingLayers(tx, defs.map((d) => d.key), {});
    const settings = defs.map((d): SettingView => {
      const countryValue = ws.country ? COUNTRY_PACKS[ws.country].values[d.key] : undefined;
      const r = carsSettings.resolve(d.key, [...(countryValue !== undefined ? [{ level: 'country' as const, value: countryValue, refLabel: ws.country! }] : []), ...(layers[d.key] ?? [])]);
      const unit = SETTING_UNITS[d.key] ?? 'number';
      const opts = (d.schema as unknown as { options?: string[] }).options;
      return {
        key: d.key, label: d.label, description: d.description, value: r.value, level: r.level, setBy: r.setBy, clamped: !!r.clamped,
        countryValue: countryValue ?? null, legal: d.legal ?? null, workspaceEditable: d.levels.includes('workspace'),
        kind: unit === 'boolean' ? 'boolean' : unit === 'choice' ? 'choice' : unit === 'money' ? 'money' : unit === 'percent_bp' ? 'percent_bp' : d.default === null ? 'nullable_number' : 'number',
        unit,
        choices: opts ?? [],
      };
    });
    const rules = await tx
      .select({ ruleId: schema.ruleVersions.ruleId, code: schema.ruleVersions.code, name: schema.ruleVersions.name, version: schema.ruleVersions.version })
      .from(schema.ruleVersions)
      .where(and(eq(schema.ruleVersions.status, 'published'), isNull(schema.ruleVersions.supersededAt)))
      .orderBy(asc(schema.ruleVersions.code));
    return { country: ws.country, currency: ws.currency, settings, rules };
  });
}
