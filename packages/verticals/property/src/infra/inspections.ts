/**
 * Condition records: at onboarding, move-in, move-out or a routine visit. Each area gets a condition,
 * a note and photos; safety items (smoke alarms, locks, rekeying) are ticked; meters and keys are read.
 * A final inspection cannot change, so a move-out is always compared with the move-in it is measured against.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { audit, OrgError, type Actor } from '@rental/platform';
import type { UploadedFile } from '@rental/platform';
import { uploadDocumentTx } from './documents';
import { run, today } from './run';

const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute(q)) as T[];
const member = (actor: Actor) => {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
};

export const INSPECTION_KINDS = ['onboarding', 'move_in', 'move_out', 'routine'] as const;
export type InspectionKind = (typeof INSPECTION_KINDS)[number];
export const INSPECTION_KIND_LABELS: Record<InspectionKind, string> = { onboarding: 'Onboarding', move_in: 'Move-in', move_out: 'Move-out', routine: 'Routine' };
export const CONDITIONS = ['new', 'good', 'fair', 'poor', 'damaged'] as const;
export type Condition = (typeof CONDITIONS)[number];
const RANK: Record<Condition, number> = { new: 0, good: 1, fair: 2, poor: 3, damaged: 4 };

export const DEFAULT_AREAS = ['Entry and living room', 'Kitchen', 'Appliances', 'Bedrooms', 'Bathrooms', 'Floors and carpet', 'Walls, paint and ceilings',
  'Windows, screens and blinds', 'Doors and locks', 'Heating and air conditioning', 'Water heater and plumbing', 'Yard, fence and exterior', 'Garage and driveway'];
/** Texas Property Code 92 security devices and smoke alarms, plus the common safety checks. */
export const SAFETY_ITEMS = ['Smoke alarm in each bedroom and hallway tested', 'Carbon monoxide alarm (gas appliances)', 'Keyed deadbolt on each exterior door',
  'Keyless bolting device on each exterior door', 'Door viewer on each exterior door', 'Window latches', 'Pin lock and bar on sliding doors',
  'Locks rekeyed since the last tenant', 'GFCI outlets in kitchen and bathrooms', 'Fire extinguisher'];

export type Area = { area: string; condition: Condition | null; note: string | null; photoIds: string[] };
export type SafetyItem = { item: string; ok: boolean | null; note: string | null };
export type Inspection = {
  id: string; propertyId: string; unitId: string | null; leaseId: string | null; kind: InspectionKind; inspectedOn: string; areas: Area[]; safety: SafetyItem[];
  meters: Record<string, string>; keys: number | null; notes: string | null; status: 'draft' | 'final'; inspectedBy: string; property: string; unit: string | null; tenant: string | null;
};

const startSchema = z.object({
  propertyId: z.uuid().optional(), unitId: z.uuid().nullish(), leaseId: z.uuid().nullish(), kind: z.enum(INSPECTION_KINDS), inspectedOn: z.iso.date().optional(),
});

/** Start an inspection with the standard areas and safety items. Move-in/out need a lease; a move-out copies the move-in's areas. */
export function startInspection(db: Db, tenantId: string, actor: Actor, input: z.input<typeof startSchema>) {
  const s = startSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await checkDateTx(tx, s.inspectedOn);
    let { propertyId, unitId } = s;
    if (s.kind === 'move_in' || s.kind === 'move_out') {
      if (!s.leaseId) throw new OrgError('Pick the lease for a move-in or move-out inspection.', 'invalid');
      const [l] = await rows<{ property_id: string; unit_id: string }>(tx, sql`select property_id, unit_id from property.leases where id = ${s.leaseId}`);
      if (!l) throw new OrgError('Lease not found.', 'not_found');
      propertyId = l.property_id; unitId = l.unit_id;
      const [dup] = await rows<{ id: string }>(tx, sql`select id from property.inspections where lease_id = ${s.leaseId} and kind = ${s.kind} limit 1`);
      if (dup) return dup.id;
    }
    if (!propertyId) throw new OrgError('Pick the property.', 'invalid');
    const [p] = await rows<{ id: string }>(tx, sql`select id from property.properties where id = ${propertyId}`);
    if (!p) throw new OrgError('Property not found.', 'not_found');
    if (unitId) {
      // QA JG-G-15: the unit must be one of this property's.
      const [u] = await rows<{ id: string }>(tx, sql`select id from property.units where id = ${unitId} and property_id = ${propertyId}`);
      if (!u) throw new OrgError('That unit is not in this property.', 'invalid');
    }
    let areas: Area[] = DEFAULT_AREAS.map((area) => ({ area, condition: null, note: null, photoIds: [] }));
    if (s.kind === 'move_out') {
      const [mi] = await rows<{ areas: Area[] }>(tx, sql`select areas from property.inspections where lease_id = ${s.leaseId!} and kind = 'move_in' order by inspected_on desc limit 1`);
      if (mi?.areas.length) areas = mi.areas.map((a) => ({ area: a.area, condition: null, note: null, photoIds: [] }));
    }
    const safety: SafetyItem[] = SAFETY_ITEMS.map((item) => ({ item, ok: null, note: null }));
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.inspections (tenant_id, property_id, unit_id, lease_id, kind, inspected_on, areas, safety, inspected_by)
      values (${tenantId}, ${propertyId}, ${unitId ?? null}, ${s.leaseId ?? null}, ${s.kind}, ${s.inspectedOn ?? (await today(tx))}, ${JSON.stringify(areas)}::text::jsonb, ${JSON.stringify(safety)}::text::jsonb, ${by}) returning id`);
    await audit(tx, tenantId, actor, { type: 'inspection', id: r!.id }, 'inspection.started', { kind: s.kind });
    return r!.id;
  });
}

const saveSchema = z.object({
  inspectedOn: z.iso.date().optional(),
  areas: z.array(z.object({ area: z.string().trim().min(1).max(80), condition: z.enum(CONDITIONS).nullable(), note: z.string().trim().max(1000).nullable() })).max(40).optional(),
  safety: z.array(z.object({ item: z.string().trim().min(1).max(120), ok: z.boolean().nullable(), note: z.string().trim().max(500).nullable() })).max(30).optional(),
  meters: z.record(z.string().max(20), z.string().trim().max(30)).optional(),
  keys: z.number().int().min(0).max(100).nullish(),
  notes: z.string().trim().max(4000).optional(),
  addArea: z.string().trim().max(80).optional(),
});

/** An inspection happened today or in the last year, not in the future (QA AM-G-14). */
async function checkDateTx(tx: Tx, day: string | undefined) {
  if (!day) return;
  const [d] = await rows<{ future: boolean; old: boolean }>(tx, sql`select ${day}::date > current_date as future, ${day}::date < current_date - 365 as old`);
  if (d!.future) throw new OrgError('The inspection date is in the future: enter the day it was done.', 'invalid');
  if (d!.old) throw new OrgError('The inspection date is more than a year ago.', 'invalid');
}

async function draftTx(tx: Tx, id: string) {
  const [i] = await rows<{ status: string; areas: Area[]; safety: SafetyItem[] }>(tx, sql`select status, areas, safety from property.inspections where id = ${z.uuid().parse(id)} for update`);
  if (!i) throw new OrgError('Inspection not found.', 'not_found');
  if (i.status === 'final') throw new OrgError('This inspection is final and cannot change.', 'conflict');
  return i;
}

/** Save what was found. Photos already on an area stay. */
export function saveInspection(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof saveSchema>) {
  const s = saveSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    member(actor);
    const cur = await draftTx(tx, id);
    await checkDateTx(tx, s.inspectedOn);
    let areas = cur.areas;
    if (s.areas) areas = s.areas.map((a) => ({ ...a, photoIds: cur.areas.find((c) => c.area === a.area)?.photoIds ?? [] }));
    if (s.addArea && !areas.some((a) => a.area === s.addArea)) areas = [...areas, { area: s.addArea, condition: null, note: null, photoIds: [] }];
    await tx.execute(sql`update property.inspections set areas = ${JSON.stringify(areas)}::text::jsonb,
      safety = ${JSON.stringify(s.safety ?? cur.safety)}::text::jsonb, updated_at = now(),
      inspected_on = coalesce(${s.inspectedOn ?? null}::date, inspected_on),
      meters = case when ${!!s.meters} then ${JSON.stringify(s.meters ?? {})}::text::jsonb else meters end,
      keys = case when ${s.keys !== undefined} then ${s.keys ?? null}::int else keys end,
      notes = case when ${s.notes !== undefined} then ${s.notes || null} else notes end where id = ${id}`);
  });
}

/** A photo for one area (stored as a document on the property, shared with the owner). */
export function addInspectionPhoto(db: Db, tenantId: string, actor: Actor, id: string, area: string, file: UploadedFile) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const cur = await draftTx(tx, id);
    const a = cur.areas.find((x) => x.area === area);
    if (!a) throw new OrgError('Area not found.', 'not_found');
    if (a.photoIds.length >= 6) throw new OrgError('Up to 6 photos per area.', 'invalid');
    const [i] = await rows<{ property_id: string; kind: string; lease_id: string | null }>(tx, sql`select property_id, kind, lease_id from property.inspections where id = ${id}`);
    // Kept private while the inspection is a draft; shared with the owner (and tenant) when it is final (QA AM-G-02).
    const docId = await uploadDocumentTx(tx, tenantId, actor, { subjectType: i!.lease_id ? 'lease' : 'property', subjectId: i!.lease_id ?? i!.property_id, kind: 'inspection', title: `${INSPECTION_KIND_LABELS[i!.kind as InspectionKind]}: ${area}`, shareOwner: false, shareTenant: false }, file);
    const areas = cur.areas.map((x) => (x.area === area ? { ...x, photoIds: [...x.photoIds, docId] } : x));
    await tx.execute(sql`update property.inspections set areas = ${JSON.stringify(areas)}::text::jsonb, updated_at = now() where id = ${id}`);
    return docId;
  });
}

/** Mark final: every area has a condition and every safety item an answer. A failed safety item needs a note. */
export function finalizeInspection(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const cur = await draftTx(tx, id);
    const blank = cur.areas.filter((a) => !a.condition);
    if (blank.length) throw new OrgError(`Give a condition for: ${blank.map((a) => a.area).slice(0, 4).join(', ')}${blank.length > 4 ? '…' : ''}.`, 'invalid');
    // QA AM-G-01: what the page asks for, the server requires: damaged or poor needs a note.
    const bare = cur.areas.filter((a) => (a.condition === 'damaged' || a.condition === 'poor') && !a.note);
    if (bare.length) throw new OrgError(`Say what is wrong with: ${bare.map((a) => a.area).slice(0, 4).join(', ')}${bare.length > 4 ? '…' : ''}.`, 'invalid');
    const unanswered = cur.safety.filter((x) => x.ok === null);
    if (unanswered.length) throw new OrgError(`Answer the safety items: ${unanswered.map((x) => x.item).slice(0, 3).join('; ')}.`, 'invalid');
    const failed = cur.safety.filter((x) => x.ok === false && !x.note);
    if (failed.length) throw new OrgError(`Say what will be done about: ${failed.map((x) => x.item).slice(0, 3).join('; ')}.`, 'invalid');
    await tx.execute(sql`update property.inspections set status = 'final', finalized_at = now(), updated_at = now() where id = ${id}`);
    const photos = cur.areas.flatMap((a) => a.photoIds);
    if (photos.length) {
      // A photo already under a legal hold keeps its sharing as it is (the hold freezes it).
      await tx.execute(sql`update property.documents d set share_owner = true, share_tenant = (i.lease_id is not null)
        from property.inspections i where i.id = ${id} and d.id = any(string_to_array(${photos.join(',')}, ',')::uuid[]) and d.removed_at is null
          and not property.document_held(d.tenant_id, d.subject_type, d.subject_id, d.property_id)`);
    }
    await audit(tx, tenantId, actor, { type: 'inspection', id }, 'inspection.final');
  });
}

const select = sql`select i.id, i.property_id as "propertyId", i.unit_id as "unitId", i.lease_id as "leaseId", i.kind, i.inspected_on::text as "inspectedOn", i.areas, i.safety, i.meters,
  i.keys, i.notes, i.status, i.inspected_by as "inspectedBy", p.name as property, u.label as unit, c.display_name as tenant
  from property.inspections i join property.properties p on p.id = i.property_id and p.tenant_id = i.tenant_id
  left join property.units u on u.id = i.unit_id and u.tenant_id = i.tenant_id
  left join property.leases l on l.id = i.lease_id and l.tenant_id = i.tenant_id left join public.customers c on c.id = l.tenant_party_id`;

export function getInspection(db: Db, tenantId: string, id: string) {
  return run(db, tenantId, async (tx) => (await rows<Inspection>(tx, sql`${select} where i.id = ${z.uuid().parse(id)}`))[0] ?? null);
}

export function listInspections(db: Db, tenantId: string, filter: { propertyId?: string; leaseId?: string } = {}) {
  return run(db, tenantId, (tx) => rows<Inspection>(tx, sql`${select} where true
    ${filter.propertyId ? sql`and i.property_id = ${filter.propertyId}` : sql``} ${filter.leaseId ? sql`and i.lease_id = ${filter.leaseId}` : sql``}
    order by i.inspected_on desc, i.created_at desc limit 200`));
}

export type Comparison = { area: string; moveIn: Area | null; moveOut: Area | null; worse: boolean }[];

/** Move-in vs move-out, area by area; `worse` marks areas whose condition dropped (a deduction needs these). */
export function compareInspections(db: Db, tenantId: string, leaseId: string) {
  return run(db, tenantId, async (tx) => {
    const list = await rows<{ kind: string; areas: Area[]; id: string; status: string; on: string }>(tx, sql`select id, kind, areas, status, inspected_on::text as on from property.inspections
      where lease_id = ${z.uuid().parse(leaseId)} and kind in ('move_in','move_out') order by inspected_on`);
    const mi = list.find((i) => i.kind === 'move_in');
    const mo = list.find((i) => i.kind === 'move_out');
    const names = [...new Set([...(mi?.areas ?? []), ...(mo?.areas ?? [])].map((a) => a.area))];
    const rowsOut: Comparison = names.map((area) => {
      const a = mi?.areas.find((x) => x.area === area) ?? null;
      const b = mo?.areas.find((x) => x.area === area) ?? null;
      // Only final inspections count as evidence (QA JG-G-15): a draft can still change.
      const final = mi?.status === 'final' && mo?.status === 'final';
      return { area, moveIn: a, moveOut: b, worse: !!(final && a?.condition && b?.condition && RANK[b.condition] > RANK[a.condition]) };
    });
    return { moveIn: mi ? { id: mi.id, on: mi.on, status: mi.status } : null, moveOut: mo ? { id: mo.id, on: mo.on, status: mo.status } : null, rows: rowsOut };
  });
}

/** Homes and leases to start an inspection on. */
export function inspectionTargets(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => ({
    units: await rows<{ propertyId: string; unitId: string; name: string }>(tx, sql`select p.id as "propertyId", u.id as "unitId", p.name || ' · ' || u.label as name
      from property.units u join property.properties p on p.id = u.property_id and p.tenant_id = u.tenant_id order by p.name, u.label limit 3000`),
    leases: await rows<{ id: string; name: string; status: string }>(tx, sql`select l.id, l.number || ' · ' || p.name || ' · ' || c.display_name as name, l.status
      from property.leases l join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id join public.customers c on c.id = l.tenant_party_id
      where l.status in ('active','ended') order by (l.status = 'active') desc, l.created_at desc limit 3000`),
  }));
}
