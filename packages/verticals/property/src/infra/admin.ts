/**
 * Phase F admin: custom fields, the books lock date, renewal buckets with an assignee, importing
 * properties from a spreadsheet, and the staff two-step rule.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { customerSchema } from '@rental/core';
import { audit, createCustomer, OrgError, type Actor, type Db, type Tx } from '@rental/db';
import { parseMajor } from '@rental/kernel';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { createLease, createProperty } from './setup';
import { run, today } from './run';

const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute(q)) as T[];

function member(actor: Actor): string {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
}

// --- custom fields ------------------------------------------------------------------------------------

export const CUSTOM_ENTITIES = ['property', 'lease', 'owner', 'tenant', 'vendor'] as const;
export const CUSTOM_KINDS = ['text', 'number', 'date', 'yes_no', 'choice'] as const;
export type CustomEntity = (typeof CUSTOM_ENTITIES)[number];
export type CustomField = { id: string; entity: CustomEntity; label: string; kind: (typeof CUSTOM_KINDS)[number]; choices: string[]; active: boolean };

const fieldSchema = z.object({
  id: z.uuid().nullish(),
  entity: z.enum(CUSTOM_ENTITIES),
  label: z.string().trim().min(1, 'Name the field.').max(80),
  kind: z.enum(CUSTOM_KINDS),
  choices: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  active: z.boolean().default(true),
}).refine((f) => f.kind !== 'choice' || f.choices.length >= 2, { message: 'A choice field needs at least two choices.', path: ['choices'] });

export function saveCustomField(db: Db, tenantId: string, actor: Actor, input: z.input<typeof fieldSchema>) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const f = fieldSchema.parse(input);
    const dup = await rows<{ id: string }>(tx, sql`select id from property.custom_fields where entity = ${f.entity} and lower(label) = lower(${f.label}) and id is distinct from ${f.id ?? null}::uuid`);
    if (dup.length) throw new OrgError('There is already a field with that name.', 'conflict');
    if (f.id) {
      const r = await tx.execute(sql`update property.custom_fields set label = ${f.label}, choices = (select coalesce(array_agg(x), '{}') from jsonb_array_elements_text(${JSON.stringify(f.choices)}::jsonb) x), active = ${f.active} where id = ${f.id} returning id`);
      if (!r.length) throw new OrgError('Field not found.', 'not_found');
      return f.id;
    }
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.custom_fields (tenant_id, entity, label, kind, choices, sort, created_by)
      values (${tenantId}, ${f.entity}, ${f.label}, ${f.kind}, (select coalesce(array_agg(x), '{}') from jsonb_array_elements_text(${JSON.stringify(f.choices)}::jsonb) x), (select coalesce(max(sort), 0) + 1 from property.custom_fields where entity = ${f.entity}), ${by}) returning id`);
    await audit(tx, tenantId, actor, { type: 'custom_field', id: r!.id }, 'custom_field.created', { entity: f.entity, label: f.label });
    return r!.id;
  });
}

export function listCustomFields(db: Db, tenantId: string, entity?: CustomEntity) {
  return run(db, tenantId, (tx) => rows<CustomField>(tx, sql`select id, entity, label, kind, choices, active from property.custom_fields
    where (${entity ?? null}::text is null or entity = ${entity ?? null}) order by entity, sort, label`));
}

/** Values of the active fields for one record, label and value, in field order. */
export function customValues(db: Db, tenantId: string, entity: CustomEntity, entityId: string) {
  return run(db, tenantId, (tx) => rows<CustomField & { value: string | null }>(tx, sql`
    select f.id, f.entity, f.label, f.kind, f.choices, f.active, v.value from property.custom_fields f
    left join property.custom_values v on v.field_id = f.id and v.tenant_id = f.tenant_id and v.entity_id = ${entityId}
    where f.entity = ${entity} and f.active order by f.sort, f.label`));
}

function cleanValue(f: CustomField, raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  if (f.kind === 'number' && !/^-?\d{1,12}(\.\d{1,4})?$/.test(v)) throw new OrgError(`${f.label}: enter a number.`, 'invalid');
  if (f.kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new OrgError(`${f.label}: enter a date.`, 'invalid');
  if (f.kind === 'yes_no' && v !== 'yes' && v !== 'no') throw new OrgError(`${f.label}: choose yes or no.`, 'invalid');
  if (f.kind === 'choice' && !f.choices.includes(v)) throw new OrgError(`${f.label}: pick one of the choices.`, 'invalid');
  return v.slice(0, 2000);
}

/** Save the values for one record. A blank value clears it. */
export function saveCustomValues(db: Db, tenantId: string, actor: Actor, entity: CustomEntity, entityId: string, values: Record<string, string>) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const fields = await rows<CustomField>(tx, sql`select id, entity, label, kind, choices, active from property.custom_fields where entity = ${entity} and active`);
    for (const f of fields) {
      if (!(f.id in values)) continue;
      const v = cleanValue(f, values[f.id] ?? '');
      if (v === null) await tx.execute(sql`delete from property.custom_values where field_id = ${f.id} and entity_id = ${entityId}`);
      else await tx.execute(sql`insert into property.custom_values (tenant_id, field_id, entity_id, value, updated_by) values (${tenantId}, ${f.id}, ${entityId}, ${v}, ${by})
        on conflict (tenant_id, field_id, entity_id) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`);
    }
    await audit(tx, tenantId, actor, { type: entity, id: entityId }, 'custom_values.saved', { fields: Object.keys(values).length });
  });
}

// --- books lock ------------------------------------------------------------------------------------

export function bookLock(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => {
    const [l] = await rows<{ locked_through: string; updated_by: string; updated_at: string }>(tx, sql`select locked_through::text, updated_by, updated_at::date::text as updated_at from property.book_locks`);
    return l ?? null;
  });
}

/**
 * Lock the books through a date: nothing can be posted on or before it, so filed statements and
 * reconciled months cannot change. Moving the date back (unlocking) needs the business owner.
 */
export function setBookLock(db: Db, tenantId: string, actor: Actor & { role: string }, lockedThrough: string | null) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const day = lockedThrough ? z.iso.date('Choose a date.').parse(lockedThrough) : null;
    if (day && day >= (await today(tx))) throw new OrgError('Lock up to yesterday at the latest.', 'invalid');
    const [cur] = await rows<{ d: string }>(tx, sql`select locked_through::text as d from property.book_locks for update`);
    if (cur && (!day || day < cur.d) && actor.role !== 'owner') throw new OrgError('Only the business owner can move the lock date back.', 'forbidden');
    if (!day) await tx.execute(sql`select property.clear_book_lock(${by})`);
    else await tx.execute(sql`insert into property.book_locks (tenant_id, locked_through, updated_by) values (${tenantId}, ${day}, ${by})
      on conflict (tenant_id) do update set locked_through = excluded.locked_through, updated_by = excluded.updated_by, updated_at = now()`);
    await audit(tx, tenantId, actor, { type: 'books', id: tenantId }, day ? 'books.locked' : 'books.unlocked', { through: day, before: cur?.d ?? null });
  });
}

// --- renewals: buckets and assignee ------------------------------------------------------------------

export const RENEWAL_BUCKETS = [
  { key: 'past', label: 'Already ended', max: -1 },
  { key: '30', label: 'Within 30 days', max: 30 },
  { key: '60', label: '31 to 60 days', max: 60 },
  { key: '90', label: '61 to 90 days', max: 90 },
  { key: 'later', label: 'Later', max: Infinity },
] as const;

export const renewalBucket = (daysLeft: number | null) => RENEWAL_BUCKETS.find((b) => (daysLeft ?? -1) <= b.max)!.key;

export function setRenewalAssignee(db: Db, tenantId: string, actor: Actor, leaseId: string, userId: string | null) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    if (userId) {
      const [m] = await rows<{ ok: boolean }>(tx, sql`select true as ok from public.memberships where tenant_id = ${tenantId} and user_id = ${userId} and status = 'active'`);
      if (!m) throw new OrgError('Choose someone on your team.', 'invalid');
    }
    const r = await tx.execute(sql`update property.leases set renewal_assignee = ${userId} where id = ${leaseId} and status = 'active' returning id`);
    if (!r.length) throw new OrgError('Lease not found.', 'not_found');
    await audit(tx, tenantId, actor, { type: 'lease', id: leaseId }, 'lease.renewal_assigned', { userId });
  });
}

/** Team members who can be given renewals. */
export function teamForAssignment(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; name: string }>(tx, sql`
    select u.id, coalesce(nullif(u.name, ''), u.email) as name from public.memberships m join public.users u on u.id = m.user_id
    where m.tenant_id = ${tenantId} and m.status = 'active' order by 2`));
}

export function renewalAssignees(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => new Map((await rows<{ id: string; who: string | null }>(tx, sql`select id, renewal_assignee as who from property.leases where status = 'active' and renewal_assignee is not null`)).map((r) => [r.id, r.who])));
}

// --- staff two-step rule --------------------------------------------------------------------------------

/** Whether every staff member of this workspace must use two-step verification (trust money). */
export function staffMfaRequired(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => settingTx(tx, P.staffMfaAll));
}

// --- import -------------------------------------------------------------------------------------------

export const IMPORT_COLUMNS = ['code', 'name', 'address', 'city', 'state', 'owner_name', 'owner_email', 'fee_percent', 'tenant_name', 'tenant_email', 'rent', 'lease_start', 'lease_end'] as const;
type ImportRow = Record<(typeof IMPORT_COLUMNS)[number], string>;
export type ImportCheck = { line: number; row: ImportRow; errors: string[] };

/** A small CSV reader: commas, quoted cells with "" inside, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim())) out.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) out.push(row);
  return out;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Check each line before anything is created. */
export function checkImport(csv: string): ImportCheck[] {
  const cells = parseCsv(csv);
  if (cells.length < 2) throw new OrgError('Paste the header line and at least one property.', 'invalid');
  if (cells.length > 501) throw new OrgError('Import up to 500 properties at a time.', 'invalid');
  const head = cells[0]!.map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const missing = IMPORT_COLUMNS.filter((c) => !head.includes(c));
  if (missing.length) throw new OrgError(`The header line is missing: ${missing.join(', ')}.`, 'invalid');
  const codes = new Set<string>();
  return cells.slice(1).map((c, i) => {
    const row = Object.fromEntries(IMPORT_COLUMNS.map((k) => [k, (c[head.indexOf(k)] ?? '').trim()])) as ImportRow;
    const errors: string[] = [];
    if (!row.code || row.code.length > 20) errors.push('code is needed (up to 20 letters)');
    else if (codes.has(row.code.toUpperCase())) errors.push('code is repeated');
    codes.add(row.code.toUpperCase());
    if (!row.name) errors.push('name is needed');
    if (!row.address || !row.city) errors.push('address and city are needed');
    if (row.state && row.state.length !== 2) errors.push('state is two letters');
    if (!row.owner_name || !row.owner_email) errors.push('owner name and email are needed');
    else if (!EMAIL.test(row.owner_email)) errors.push('owner email is not valid');
    if (!/^\d{1,2}(\.\d{1,2})?$/.test(row.fee_percent)) errors.push('fee_percent like 8 or 8.5');
    const tenant = row.tenant_name || row.tenant_email || row.rent || row.lease_start;
    if (tenant) {
      if (!row.tenant_name || !row.tenant_email) errors.push('tenant name and email are needed');
      else if (!EMAIL.test(row.tenant_email)) errors.push('tenant email is not valid');
      if (!/^\d{1,7}(\.\d{1,2})?$/.test(row.rent.replace(/[$,]/g, ''))) errors.push('rent like 1800');
      if (!DATE.test(row.lease_start)) errors.push('lease_start like 2026-01-01');
      if (row.lease_end && (!DATE.test(row.lease_end) || row.lease_end <= row.lease_start)) errors.push('lease_end after lease_start');
    }
    return { line: i + 2, row, errors };
  });
}

/**
 * Create the properties that passed the check: owner (matched by email), property, and the tenant's
 * lease when given. Existing tenants come in without a placement fee. Each line stands alone.
 */
export async function runImport(db: Db, tenantId: string, actor: Actor, csv: string) {
  const by = member(actor);
  const checks = checkImport(csv);
  const skipped: { line: number; reason: string }[] = checks.filter((c) => c.errors.length).map((c) => ({ line: c.line, reason: c.errors.join('; ') }));
  const existing = await run(db, tenantId, (tx) => rows<{ code: string }>(tx, sql`select upper(code) as code from property.properties`));
  const taken = new Set(existing.map((e) => e.code));
  const person = async (name: string, email: string) => {
    const [found] = await run(db, tenantId, (tx) => rows<{ id: string }>(tx, sql`select id from public.customers where lower(email::text) = lower(${email}) limit 1`));
    if (found) return found.id;
    const [firstName, ...rest] = name.split(/\s+/);
    return (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName, lastName: rest.join(' ') || '-', email, address: { country: 'US' } }))).id;
  };
  const day = await run(db, tenantId, (tx) => today(tx));
  let created = 0;
  for (const c of checks) {
    if (c.errors.length) continue;
    const r = c.row;
    if (taken.has(r.code.toUpperCase())) { skipped.push({ line: c.line, reason: `code ${r.code} is already used` }); continue; }
    try {
      const owner = await person(r.owner_name, r.owner_email);
      const p = await createProperty(db, tenantId, actor, {
        code: r.code.toUpperCase(), name: r.name, line1: r.address, city: r.city, region: (r.state || 'TX').toUpperCase(),
        owners: [{ partyId: owner, shareBp: 10_000 }], managementBp: Math.round(Number(r.fee_percent) * 100), startsOn: r.lease_start && r.lease_start < day ? r.lease_start : day,
      });
      if (r.tenant_name) {
        const t = await person(r.tenant_name, r.tenant_email);
        await createLease(db, tenantId, actor, { unitId: p.unitId, tenantPartyId: t, startsOn: r.lease_start, rentMinor: parseMajor(r.rent.replace(/[$,]/g, ''), 'USD').amount,
          termEndsOn: r.lease_end || null, chargePlacementFee: false });
      }
      taken.add(r.code.toUpperCase());
      created++;
    } catch (e) {
      skipped.push({ line: c.line, reason: e instanceof OrgError || e instanceof z.ZodError ? (e instanceof z.ZodError ? e.issues[0]?.message ?? 'invalid' : e.message) : 'could not be saved' });
    }
  }
  await run(db, tenantId, async (tx) => {
    const [row] = await rows<{ id: string }>(tx, sql`insert into property.import_runs (tenant_id, kind, rows, created, skipped, created_by)
      values (${tenantId}, 'properties', ${checks.length}, ${created}, ${JSON.stringify(skipped)}::jsonb, ${by}) returning id`);
    await audit(tx, tenantId, actor, { type: 'import', id: row!.id }, 'import.properties', { rows: checks.length, created });
  });
  return { rows: checks.length, created, skipped: skipped.sort((a, b) => a.line - b.line) };
}

export function importHistory(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; rows: number; created: number; skipped: { line: number; reason: string }[]; at: string }>(tx, sql`
    select id, rows, created, skipped, to_char(created_at, 'YYYY-MM-DD HH24:MI') as at from property.import_runs order by created_at desc limit 10`));
}

/** Every saved value for one kind of record: entity id → field id → value. */
export function customValuesMap(db: Db, tenantId: string, entity: CustomEntity) {
  return run(db, tenantId, async (tx) => {
    const out = new Map<string, Record<string, string>>();
    for (const v of await rows<{ entity_id: string; field_id: string; value: string }>(tx, sql`select v.entity_id, v.field_id, v.value from property.custom_values v
      join property.custom_fields f on f.id = v.field_id and f.tenant_id = v.tenant_id where f.entity = ${entity} and f.active`)) {
      out.set(v.entity_id, { ...(out.get(v.entity_id) ?? {}), [v.field_id]: v.value });
    }
    return out;
  });
}
