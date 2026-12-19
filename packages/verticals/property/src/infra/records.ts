/**
 * The records a brokerage keeps besides the money (M&G plan pages 4, 6, 9, 10): accommodation requests,
 * owner and tenant disputes, reopening an approved month, licenses and filings, written supervision,
 * complaints and regulator requests, proof of required notices (IABS, Consumer Protection Notice),
 * legal holds and the disposal log.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { alreadyAlertedTx, notifyApproversTx } from './notices';
import { run, today } from './run';

const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute(q)) as T[];
const member = (actor: Actor) => {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
};
const day = (msg: string) => z.iso.date(msg);
const opt = (max: number) => z.string().trim().max(max).optional().transform((v) => v || null);
async function notFuture(tx: Tx, d: string) {
  if (d > (await today(tx))) throw new OrgError('The date cannot be in the future.', 'invalid');
}
async function plusDays(tx: Tx, from: string, days: number) {
  return (await rows<{ d: string }>(tx, sql`select (${from}::date + ${days}::int)::text as d`))[0]!.d;
}

// ---------------------------------------------------------------- accommodation requests

const accSchema = z.object({
  partyId: z.uuid('Pick the person.'), applicationId: z.uuid().nullish(), leaseId: z.uuid().nullish(),
  kind: z.enum(['accommodation', 'modification']), request: z.string().trim().min(3, 'Write what was asked.').max(4000), receivedOn: day('Enter the date it was received.'),
});

export function addAccommodationRequest(db: Db, tenantId: string, actor: Actor, input: z.input<typeof accSchema>) {
  const a = accSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await notFuture(tx, a.receivedOn);
    const due = await plusDays(tx, a.receivedOn, await settingTx(tx, P.accommodationDays));
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.accommodation_requests (tenant_id, party_id, application_id, lease_id, kind, request, received_on, response_due_on, created_by)
      values (${tenantId}, ${a.partyId}, ${a.applicationId ?? null}, ${a.leaseId ?? null}, ${a.kind}, ${a.request}, ${a.receivedOn}, ${due}, ${by}) returning id`);
    await audit(tx, tenantId, actor, { type: 'accommodation', id: r!.id }, 'accommodation.received', { kind: a.kind });
    await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `accommodation:${r!.id}`, path: '/records#accommodations', what: `An ${a.kind} request to answer by ${due}` });
    return r!.id;
  });
}

const accDecision = z.object({ status: z.enum(['info_requested', 'approved', 'alternative', 'denied', 'withdrawn']), note: opt(4000) });

/** Decide (or ask for more information). An alternative or a denial needs the reason written down. */
export function decideAccommodation(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof accDecision>) {
  const d = accDecision.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const [a] = await rows<{ status: string; created_by: string }>(tx, sql`select status, created_by from property.accommodation_requests where id = ${z.uuid().parse(id)} for update`);
    if (!a) throw new OrgError('Not found.', 'not_found');
    if (!['open', 'info_requested'].includes(a.status)) throw new OrgError('This request was already decided.', 'conflict');
    if ((d.status === 'alternative' || d.status === 'denied') && !d.note) throw new OrgError('Write the reason, and any alternative offered.', 'invalid');
    const decided = d.status !== 'info_requested';
    await tx.execute(sql`update property.accommodation_requests set status = ${d.status}, decision_note = coalesce(${d.note}, decision_note), updated_at = now(),
      decided_by = ${decided ? by : null}, decided_at = ${decided ? sql`now()` : null} where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'accommodation', id }, `accommodation.${d.status}`);
  });
}

export type AccommodationRow = { id: string; person: string; kind: string; request: string; receivedOn: string; dueOn: string; late: boolean; status: string; note: string | null; decidedAt: string | null; about: string | null };

export function listAccommodations(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<AccommodationRow>(tx, sql`select a.id, c.display_name as person, a.kind, a.request, a.received_on::text as "receivedOn", a.response_due_on::text as "dueOn",
    (a.status in ('open','info_requested') and a.response_due_on < current_date) as late, a.status, a.decision_note as note, a.decided_at::date::text as "decidedAt",
    coalesce(ap.number, l.number) as about
    from property.accommodation_requests a join public.customers c on c.id = a.party_id and c.tenant_id = a.tenant_id
    left join property.applications ap on ap.id = a.application_id and ap.tenant_id = a.tenant_id left join property.leases l on l.id = a.lease_id and l.tenant_id = a.tenant_id
    order by (a.status in ('open','info_requested')) desc, a.response_due_on limit 200`));
}

// ---------------------------------------------------------------- disputes

export const DISPUTE_SUBJECTS = ['charge', 'payment', 'statement', 'deposit', 'repair', 'other'] as const;
const disputeSchema = z.object({
  partyId: z.uuid('Pick the owner or tenant.'), subject: z.enum(DISPUTE_SUBJECTS), propertyId: z.uuid().nullish(), amountMinor: z.number().int().min(0).nullish(),
  summary: z.string().trim().min(3, 'Write what is disputed.').max(4000), receivedOn: day('Enter the date it was received.'),
});

export function openDispute(db: Db, tenantId: string, actor: Actor, input: z.input<typeof disputeSchema>) {
  const d = disputeSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await notFuture(tx, d.receivedOn);
    const due = await plusDays(tx, d.receivedOn, await settingTx(tx, P.disputeDays));
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.disputes (tenant_id, party_id, subject, property_id, amount_minor, summary, received_on, response_due_on, created_by)
      values (${tenantId}, ${d.partyId}, ${d.subject}, ${d.propertyId ?? null}, ${d.amountMinor ?? null}, ${d.summary}, ${d.receivedOn}, ${due}, ${by}) returning id`);
    await audit(tx, tenantId, actor, { type: 'dispute', id: r!.id }, 'dispute.opened', { subject: d.subject });
    await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `dispute:${r!.id}`, path: '/records#disputes', what: `A ${d.subject} dispute to answer by ${due}` });
    return r!.id;
  });
}

const resolveSchema = z.object({ status: z.enum(['resolved', 'rejected']), resolution: z.string().trim().min(3, 'Write what was decided and told to them.').max(4000) });

export function resolveDispute(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof resolveSchema>) {
  const r = resolveSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const x = await rows(tx, sql`update property.disputes set status = ${r.status}, resolution = ${r.resolution}, resolved_by = ${by}, resolved_at = now()
      where id = ${z.uuid().parse(id)} and status = 'open' returning id`);
    if (!x.length) throw new OrgError('This dispute is already closed.', 'conflict');
    await audit(tx, tenantId, actor, { type: 'dispute', id }, `dispute.${r.status}`);
  });
}

export function listDisputes(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; person: string; subject: string; property: string | null; amount: string | null; summary: string; receivedOn: string; dueOn: string; late: boolean; status: string; resolution: string | null }>(tx, sql`
    select d.id, c.display_name as person, d.subject, p.name as property, d.amount_minor::text as amount, d.summary, d.received_on::text as "receivedOn", d.response_due_on::text as "dueOn",
      (d.status = 'open' and d.response_due_on < current_date) as late, d.status, d.resolution
    from property.disputes d join public.customers c on c.id = d.party_id and c.tenant_id = d.tenant_id left join property.properties p on p.id = d.property_id and p.tenant_id = d.tenant_id
    order by (d.status = 'open') desc, d.response_due_on limit 200`));
}

// ---------------------------------------------------------------- reopening an approved month

export function requestMonthReopen(db: Db, tenantId: string, actor: Actor, reconciliationId: string, reason: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const why = z.string().trim().min(10, 'Explain why the month must be reopened (at least a sentence).').max(2000).parse(reason);
    const [r] = await rows<{ book_id: string; period: string; status: string }>(tx, sql`select book_id, period, status from platform.reconciliations where id = ${z.uuid().parse(reconciliationId)}`);
    if (!r || r.status !== 'approved') throw new OrgError('Only an approved month can be reopened.', 'invalid');
    const [later] = await rows<{ period: string }>(tx, sql`select period from platform.reconciliations where book_id = ${r.book_id} and period > ${r.period} and status = 'approved' order by period limit 1`);
    if (later) throw new OrgError(`Reopen ${later.period} first: later months were measured against this one.`, 'invalid');
    const [q] = await rows<{ id: string }>(tx, sql`insert into platform.reconciliation_reopens (tenant_id, book_id, period, reconciliation_id, reason, requested_by)
      values (${tenantId}, ${r.book_id}, ${r.period}, ${reconciliationId}, ${why}, ${by}) on conflict do nothing returning id`);
    if (!q) throw new OrgError('A reopen request is already waiting for this month.', 'conflict');
    await audit(tx, tenantId, actor, { type: 'reconciliation', id: reconciliationId }, 'reconciliation.reopen_requested', { period: r.period });
    await notifyApproversTx(tx, tenantId, { type: 'prop_approval_needed', key: `reopen:${q.id}`, path: '/month-end', skipUser: by, what: `Reopening the approved ${r.period} month: ${why}` });
    return q.id;
  });
}

export function decideMonthReopen(db: Db, tenantId: string, actor: Actor, reopenId: string, approve: boolean) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    if (approve) {
      await tx.execute(sql`select platform.approve_reconciliation_reopen(${z.uuid().parse(reopenId)}, ${by})`);
    } else {
      const r = await rows(tx, sql`update platform.reconciliation_reopens set status = 'refused', approved_by = ${by}, approved_at = now()
        where id = ${z.uuid().parse(reopenId)} and status = 'requested' and requested_by <> ${by} returning id`);
      if (!r.length) throw new OrgError('Nothing to refuse, or you asked for it yourself.', 'invalid');
    }
    await audit(tx, tenantId, actor, { type: 'reconciliation_reopen', id: reopenId }, approve ? 'reconciliation.reopened' : 'reconciliation.reopen_refused');
  });
}

export function listMonthReopens(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; period: string; reason: string; status: string; requestedBy: string; requestedByName: string; requestedAt: string; approvedAt: string | null; reconciliationId: string }>(tx, sql`
    select q.id, q.period, q.reason, q.status, q.requested_by as "requestedBy", coalesce(u.name, q.requested_by) as "requestedByName", q.requested_at::date::text as "requestedAt",
      q.approved_at::date::text as "approvedAt", q.reconciliation_id as "reconciliationId"
    from platform.reconciliation_reopens q left join public.users u on u.id = q.requested_by order by q.requested_at desc limit 50`));
}

// ---------------------------------------------------------------- licenses and filings

export const LICENSE_KINDS = ['broker_license', 'sales_license', 'entity_license', 'assumed_name', 'entity_filing', 'eo_insurance', 'liability_insurance', 'other'] as const;
export const LICENSE_LABELS: Record<(typeof LICENSE_KINDS)[number], string> = {
  broker_license: 'Broker license (TREC)', sales_license: 'Sales agent license (TREC)', entity_license: 'Business entity broker license (TREC)', assumed_name: 'Assumed name (DBA) filing',
  entity_filing: 'Entity filing (Secretary of State)', eo_insurance: 'Errors and omissions insurance', liability_insurance: 'General liability insurance', other: 'Other',
};
const licenseSchema = z.object({
  id: z.uuid().nullish(), kind: z.enum(LICENSE_KINDS), holder: z.string().trim().min(2, 'Enter whose license it is.').max(200), number: opt(80),
  issuedOn: z.iso.date().nullish(), expiresOn: z.iso.date().nullish(), documentId: z.uuid().nullish(), note: opt(1000),
});

export function saveLicense(db: Db, tenantId: string, actor: Actor, input: z.input<typeof licenseSchema>) {
  const l = licenseSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    if (l.issuedOn && l.expiresOn && l.expiresOn < l.issuedOn) throw new OrgError('It expires before it was issued.', 'invalid');
    if (l.id) {
      const r = await rows(tx, sql`update property.license_records set kind = ${l.kind}, holder = ${l.holder}, number = ${l.number}, issued_on = ${l.issuedOn ?? null}, expires_on = ${l.expiresOn ?? null},
        document_id = coalesce(${l.documentId ?? null}::uuid, document_id), note = ${l.note}, updated_at = now() where id = ${l.id} returning id`);
      if (!r.length) throw new OrgError('Not found.', 'not_found');
      await audit(tx, tenantId, actor, { type: 'license', id: l.id }, 'license.updated', { kind: l.kind });
      return l.id;
    }
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.license_records (tenant_id, kind, holder, number, issued_on, expires_on, document_id, note, created_by)
      values (${tenantId}, ${l.kind}, ${l.holder}, ${l.number}, ${l.issuedOn ?? null}, ${l.expiresOn ?? null}, ${l.documentId ?? null}, ${l.note}, ${by}) returning id`);
    await audit(tx, tenantId, actor, { type: 'license', id: r!.id }, 'license.added', { kind: l.kind });
    return r!.id;
  });
}

export function listLicenses(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; kind: string; holder: string; number: string | null; issuedOn: string | null; expiresOn: string | null; expired: boolean; soon: boolean; documentId: string | null; note: string | null }>(tx, sql`
    select id, kind, holder, number, issued_on::text as "issuedOn", expires_on::text as "expiresOn", (expires_on < current_date) as expired,
      (expires_on >= current_date and expires_on < current_date + 60) as soon, document_id as "documentId", note
    from property.license_records order by expires_on nulls last, kind limit 200`));
}

// ---------------------------------------------------------------- supervision

export const SUPERVISION_ROLES = ['designated_broker', 'supervising_broker', 'sales_agent', 'property_manager', 'assistant', 'bookkeeper'] as const;
export const SUPERVISION_LABELS: Record<(typeof SUPERVISION_ROLES)[number], string> = {
  designated_broker: 'Designated broker', supervising_broker: 'Supervising broker', sales_agent: 'Licensed sales agent', property_manager: 'Property manager', assistant: 'Unlicensed assistant', bookkeeper: 'Bookkeeper',
};
const supSchema = z.object({
  userId: z.string().min(1).max(100), role: z.enum(SUPERVISION_ROLES), supervisorUserId: z.string().max(100).nullish().transform((v) => v || null),
  licenseNumber: opt(80), duties: z.string().trim().min(3, 'Write what this person may do.').max(2000), startsOn: day('Enter the start date.'), documentId: z.uuid().nullish(),
});

/** Written supervision: who does what, under whom. A new assignment for the same person ends the previous one. */
export function assignSupervision(db: Db, tenantId: string, actor: Actor, input: z.input<typeof supSchema>) {
  const s = supSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    if (s.supervisorUserId === s.userId) throw new OrgError('Nobody supervises themselves.', 'invalid');
    if (s.role !== 'designated_broker' && !s.supervisorUserId) throw new OrgError('Pick who supervises this person.', 'invalid');
    const ids = [s.userId, s.supervisorUserId].filter(Boolean) as string[];
    const found = await rows<{ id: string }>(tx, sql`select user_id as id from public.memberships where tenant_id = ${tenantId} and status = 'active' and user_id = any(string_to_array(${ids.join(',')}, ','))`);
    if (found.length !== ids.length) throw new OrgError('Pick members of your team.', 'invalid');
    await tx.execute(sql`update property.supervision set ends_on = greatest(starts_on, ${s.startsOn}::date - 1) where user_id = ${s.userId} and ends_on is null`);
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.supervision (tenant_id, user_id, role, supervisor_user_id, license_number, duties, starts_on, document_id, created_by)
      values (${tenantId}, ${s.userId}, ${s.role}, ${s.supervisorUserId}, ${s.licenseNumber}, ${s.duties}, ${s.startsOn}, ${s.documentId ?? null}, ${by}) returning id`);
    await audit(tx, tenantId, actor, { type: 'supervision', id: r!.id }, 'supervision.assigned', { userId: s.userId, role: s.role });
    return r!.id;
  });
}

export function endSupervision(db: Db, tenantId: string, actor: Actor, id: string, endsOn: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const d = day('Enter the end date.').parse(endsOn);
    const r = await rows(tx, sql`update property.supervision set ends_on = ${d} where id = ${z.uuid().parse(id)} and ends_on is null and starts_on <= ${d} returning id`);
    if (!r.length) throw new OrgError('Nothing to end, or the date is before it started.', 'invalid');
    await audit(tx, tenantId, actor, { type: 'supervision', id }, 'supervision.ended');
  });
}

export function listSupervision(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; userId: string; name: string; role: string; supervisor: string | null; licenseNumber: string | null; duties: string; startsOn: string; endsOn: string | null; current: boolean }>(tx, sql`
    select s.id, s.user_id as "userId", coalesce(u.name, s.user_id) as name, s.role, su.name as supervisor, s.license_number as "licenseNumber", s.duties,
      s.starts_on::text as "startsOn", s.ends_on::text as "endsOn", (s.ends_on is null or s.ends_on >= current_date) as current
    from property.supervision s left join public.users u on u.id = s.user_id left join public.users su on su.id = s.supervisor_user_id
    order by (s.ends_on is null or s.ends_on >= current_date) desc, s.role, name limit 200`));
}

// ---------------------------------------------------------------- complaints

export const COMPLAINT_SOURCES = ['tenant', 'owner', 'applicant', 'neighbor', 'trec', 'other_regulator', 'other'] as const;
export const COMPLAINT_SOURCE_LABELS: Record<(typeof COMPLAINT_SOURCES)[number], string> = { tenant: 'Tenant', owner: 'Owner', applicant: 'Applicant', neighbor: 'Neighbor', trec: 'TREC', other_regulator: 'Other regulator', other: 'Other' };
const complaintSchema = z.object({
  source: z.enum(COMPLAINT_SOURCES), fromName: z.string().trim().min(1, 'Enter who it is from.').max(200), partyId: z.uuid().nullish(),
  summary: z.string().trim().min(3, 'Write what the complaint says.').max(4000), receivedOn: day('Enter the date it was received.'), dueOn: z.iso.date().nullish(),
  assignedTo: z.string().max(100).nullish().transform((v) => v || null),
});

/** Log a complaint or regulator request. A regulator's own deadline overrides the default. */
export function logComplaint(db: Db, tenantId: string, actor: Actor, input: z.input<typeof complaintSchema>) {
  const c = complaintSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await notFuture(tx, c.receivedOn);
    const due = c.dueOn ?? (await plusDays(tx, c.receivedOn, await settingTx(tx, P.complaintDays)));
    if (due < c.receivedOn) throw new OrgError('The response date is before it was received.', 'invalid');
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.complaints (tenant_id, source, from_name, party_id, summary, received_on, response_due_on, assigned_to, created_by)
      values (${tenantId}, ${c.source}, ${c.fromName}, ${c.partyId ?? null}, ${c.summary}, ${c.receivedOn}, ${due}, ${c.assignedTo}, ${by}) returning id`);
    await audit(tx, tenantId, actor, { type: 'complaint', id: r!.id }, 'complaint.logged', { source: c.source });
    await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `complaint:${r!.id}`, path: '/records#complaints', what: `A complaint from ${c.fromName} (${COMPLAINT_SOURCE_LABELS[c.source]}) to answer by ${due}` });
    return r!.id;
  });
}

const respondSchema = z.object({ response: z.string().trim().min(3, 'Write the response.').max(4000), respondedOn: day('Enter the date it was sent.'), correctiveAction: opt(4000) });

export function respondComplaint(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof respondSchema>) {
  const r = respondSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    member(actor);
    await notFuture(tx, r.respondedOn);
    const x = await rows(tx, sql`update property.complaints set status = 'responded', response = ${r.response}, responded_on = ${r.respondedOn}, corrective_action = ${r.correctiveAction}
      where id = ${z.uuid().parse(id)} and status = 'open' returning id`);
    if (!x.length) throw new OrgError('This complaint was already answered.', 'conflict');
    await audit(tx, tenantId, actor, { type: 'complaint', id }, 'complaint.responded');
  });
}

/** Closing is the broker's sign-off; a different person from the one who logged it when the second-person rule is on. */
export function closeComplaint(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const [c] = await rows<{ status: string; created_by: string }>(tx, sql`select status, created_by from property.complaints where id = ${z.uuid().parse(id)} for update`);
    if (!c || c.status !== 'responded') throw new OrgError('Answer the complaint before closing it.', 'invalid');
    if (c.created_by === by && (await settingTx(tx, P.complianceSecondPerson))) throw new OrgError('A different person closes the complaint than the one who logged it.', 'forbidden');
    await tx.execute(sql`update property.complaints set status = 'closed', closed_by = ${by}, closed_at = now() where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'complaint', id }, 'complaint.closed');
  });
}

export function listComplaints(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; source: string; fromName: string; summary: string; receivedOn: string; dueOn: string; late: boolean; status: string; response: string | null; respondedOn: string | null; correctiveAction: string | null; assignee: string | null }>(tx, sql`
    select c.id, c.source, c.from_name as "fromName", c.summary, c.received_on::text as "receivedOn", c.response_due_on::text as "dueOn",
      (c.status = 'open' and c.response_due_on < current_date) as late, c.status, c.response, c.responded_on::text as "respondedOn", c.corrective_action as "correctiveAction", u.name as assignee
    from property.complaints c left join public.users u on u.id = c.assigned_to order by (c.status <> 'closed') desc, c.response_due_on limit 200`));
}

// ---------------------------------------------------------------- notice deliveries

export const NOTICES = ['iabs', 'consumer_protection', 'fair_housing', 'lead_paint', 'flood', 'other'] as const;
export const NOTICE_LABELS: Record<(typeof NOTICES)[number], string> = {
  iabs: 'Information About Brokerage Services', consumer_protection: 'TREC Consumer Protection Notice', fair_housing: 'Fair housing notice', lead_paint: 'Lead-based paint disclosure', flood: 'Flood disclosure', other: 'Other notice',
};
const deliverySchema = z.object({
  notice: z.enum(NOTICES), toName: z.string().trim().min(1, 'Enter who received it.').max(200), partyId: z.uuid().nullish(), leadId: z.uuid().nullish(),
  method: z.enum(['email', 'in_person', 'website', 'mail', 'portal']), givenOn: day('Enter the date it was given.'), note: opt(500),
});

export function recordNoticeDelivery(db: Db, tenantId: string, actor: Actor, input: z.input<typeof deliverySchema>) {
  const d = deliverySchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await notFuture(tx, d.givenOn);
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.notice_deliveries (tenant_id, notice, to_name, party_id, lead_id, method, given_on, note, created_by)
      values (${tenantId}, ${d.notice}, ${d.toName}, ${d.partyId ?? null}, ${d.leadId ?? null}, ${d.method}, ${d.givenOn}, ${d.note}, ${by}) returning id`);
    if (d.notice === 'iabs' && d.leadId) await tx.execute(sql`update property.owner_leads set iabs_given_at = coalesce(iabs_given_at, ${d.givenOn}::timestamptz) where id = ${d.leadId}`);
    await audit(tx, tenantId, actor, { type: 'notice_delivery', id: r!.id }, 'notice.delivered', { notice: d.notice });
    return r!.id;
  });
}

export function listNoticeDeliveries(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; notice: string; toName: string; method: string; givenOn: string; note: string | null }>(tx, sql`
    select id, notice, to_name as "toName", method, given_on::text as "givenOn", note from property.notice_deliveries order by given_on desc, created_at desc limit 300`));
}

// ---------------------------------------------------------------- legal holds and disposal

const holdSchema = z.object({ subjectType: z.enum(['property', 'lease', 'party', 'workspace']), subjectId: z.uuid().nullish(), reason: z.string().trim().min(3, 'Write why (a claim, a subpoena, a dispute).').max(1000) });

export function placeLegalHold(db: Db, tenantId: string, actor: Actor, input: z.input<typeof holdSchema>) {
  const h = holdSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    if (h.subjectType !== 'workspace' && !h.subjectId) throw new OrgError('Pick what the hold covers.', 'invalid');
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.legal_holds (tenant_id, subject_type, subject_id, reason, placed_by)
      values (${tenantId}, ${h.subjectType}, ${h.subjectType === 'workspace' ? null : h.subjectId!}, ${h.reason}, ${by}) returning id`);
    await audit(tx, tenantId, actor, { type: 'legal_hold', id: r!.id }, 'legal_hold.placed', { subject: h.subjectType });
    return r!.id;
  });
}

/** Only the business owner releases a hold, with a note. */
export function releaseLegalHold(db: Db, tenantId: string, actor: Actor & { role?: string }, id: string, note: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const n = z.string().trim().min(3, 'Say why the hold can end.').max(1000).parse(note);
    const [m] = await rows<{ role: string }>(tx, sql`select role from public.memberships where tenant_id = ${tenantId} and user_id = ${by} and status = 'active'`);
    if (m?.role !== 'owner') throw new OrgError('Only the business owner can release a legal hold.', 'forbidden');
    const r = await rows(tx, sql`update property.legal_holds set released_by = ${by}, released_at = now(), release_note = ${n} where id = ${z.uuid().parse(id)} and released_at is null returning id`);
    if (!r.length) throw new OrgError('This hold is already released.', 'conflict');
    await audit(tx, tenantId, actor, { type: 'legal_hold', id }, 'legal_hold.released');
  });
}

export function listLegalHolds(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; subjectType: string; subject: string | null; reason: string; placedAt: string; placedBy: string; releasedAt: string | null; releaseNote: string | null }>(tx, sql`
    select h.id, h.subject_type as "subjectType",
      case h.subject_type when 'property' then (select name from property.properties where id = h.subject_id) when 'lease' then (select number from property.leases where id = h.subject_id)
        when 'party' then (select display_name from public.customers where id = h.subject_id) else 'Whole workspace' end as subject,
      h.reason, h.placed_at::date::text as "placedAt", coalesce(u.name, h.placed_by) as "placedBy", h.released_at::date::text as "releasedAt", h.release_note as "releaseNote"
    from property.legal_holds h left join public.users u on u.id = h.placed_by order by (h.released_at is null) desc, h.placed_at desc limit 100`));
}

const disposalSchema = z.object({
  what: z.string().trim().min(3, 'Describe the records.').max(500), recordsFrom: z.iso.date().nullish(), recordsTo: z.iso.date().nullish(),
  method: z.enum(['shredded', 'deleted', 'returned', 'other']), disposedOn: day('Enter the date.'), witness: opt(120),
}).refine((d) => !d.recordsFrom || !d.recordsTo || d.recordsFrom <= d.recordsTo, { message: 'The records "from" date is after the "to" date.', path: ['recordsTo'] });

/** Log a disposal of old records. Refused while the workspace is under a hold, or for records under four years old. */
export function logDisposal(db: Db, tenantId: string, actor: Actor, input: z.input<typeof disposalSchema>) {
  const d = disposalSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await notFuture(tx, d.disposedOn);
    const [hold] = await rows<{ id: string }>(tx, sql`select id from property.legal_holds where released_at is null limit 1`);
    if (hold) throw new OrgError('A legal hold is in place. Release it (or check it does not cover these records) before disposing of anything.', 'invalid');
    if (d.recordsTo) {
      const [young] = await rows<{ y: boolean }>(tx, sql`select ${d.recordsTo}::date > current_date - interval '4 years' as y`);
      if (young!.y) throw new OrgError('Brokerage records are kept for four years. These are too recent to dispose of.', 'invalid');
    }
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.disposal_log (tenant_id, what, records_from, records_to, method, disposed_on, disposed_by, witness)
      values (${tenantId}, ${d.what}, ${d.recordsFrom ?? null}, ${d.recordsTo ?? null}, ${d.method}, ${d.disposedOn}, ${by}, ${d.witness}) returning id`);
    await audit(tx, tenantId, actor, { type: 'disposal', id: r!.id }, 'records.disposed', { method: d.method });
    return r!.id;
  });
}

export function listDisposals(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; what: string; recordsFrom: string | null; recordsTo: string | null; method: string; disposedOn: string; by: string; witness: string | null }>(tx, sql`
    select d.id, d.what, d.records_from::text as "recordsFrom", d.records_to::text as "recordsTo", d.method, d.disposed_on::text as "disposedOn", coalesce(u.name, d.disposed_by) as by, d.witness
    from property.disposal_log d left join public.users u on u.id = d.disposed_by order by d.disposed_on desc limit 100`));
}

/** Expiring licenses and late records, for the worker's daily alerts. Records already alerted are skipped in one query. */
export function recordDeadlines(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => {
    const due: { key: string; path: string; what: string }[] = [];
    for (const l of await rows<{ id: string; kind: string; holder: string; expires: string; expired: boolean }>(tx, sql`select id, kind, holder, expires_on::text as expires, expires_on < current_date as expired
      from property.license_records where expires_on < current_date + 60 limit 2000`)) {
      due.push({ key: `license:${l.id}:${l.expires}:${l.expired ? 'late' : 'soon'}`, path: '/records#licenses',
        what: `${LICENSE_LABELS[l.kind as keyof typeof LICENSE_LABELS]} for ${l.holder} ${l.expired ? 'expired' : 'expires'} ${l.expires}` });
    }
    for (const c of await rows<{ id: string; from_name: string; due: string }>(tx, sql`select id, from_name, response_due_on::text as due from property.complaints where status = 'open' and response_due_on < current_date limit 2000`)) {
      due.push({ key: `complaint-late:${c.id}`, path: '/records#complaints', what: `The complaint from ${c.from_name} was due ${c.due}` });
    }
    for (const a of await rows<{ id: string; number: string; due: string }>(tx, sql`select id, number, decision_due_on::text as due from property.applications where status in ('submitted','screening') and decision_due_on < current_date limit 2000`)) {
      due.push({ key: `decision-late:${a.id}`, path: `/leasing/applications/${a.id}`, what: `Application ${a.number} needed a decision by ${a.due}` });
    }
    const sent = await alreadyAlertedTx(tx, due.map((d) => d.key));
    let n = 0;
    for (const d of due) if (!sent.has(d.key)) n += await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', ...d });
    return n;
  });
}

/** Active team members, for pickers (on call, supervision, assignee). */
export function teamMembers(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; name: string; role: string }>(tx, sql`select u.id, u.name, m.role from public.memberships m join public.users u on u.id = m.user_id
    where m.tenant_id = ${tenantId} and m.status = 'active' order by u.name`));
}

/** Owners and tenants, for pickers on disputes and accommodation requests. */
export function partiesForRecords(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; name: string; roles: string }>(tx, sql`select c.id, c.display_name as name, string_agg(distinct r.role, ', ' order by r.role) as roles
    from public.customers c join platform.party_roles r on r.party_id = c.id and r.tenant_id = c.tenant_id and r.role in ('owner','tenant','applicant') and r.until is null
    group by c.id, c.display_name order by c.display_name limit 3000`));
}
