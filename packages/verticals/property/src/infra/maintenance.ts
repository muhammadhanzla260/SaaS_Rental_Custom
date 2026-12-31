/**
 * Repairs. A work order is a job at a property: reported, estimated, approved where the rules say,
 * sent to a vendor with a private job link, scheduled, done. Spending an owner's money needs the owner's
 * approval above their limit and a second team member's above the company limit (both settings); an
 * emergency may skip the owner if the setting allows. Every step is written to the job's history.
 */
import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { decryptSecret, encryptSecret } from '@rental/platform-db';
import { audit, getFile, OrgError, readFileBytes, type Actor, type UploadedFile } from '@rental/platform';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { uploadDocumentTx } from './documents';
import { appUrl, dateText, notifyApproversTx, notifyPartyTx, slugOf, usdText } from './notices';
import { run } from './run';
import { openLinkOnly } from './link-open';
import { vendorBlockTx } from './vendors';
import { ownerReplyDueTx, serviceTargetsTx } from './repair-ops';

export const WO_CATEGORIES = ['plumbing', 'electrical', 'hvac', 'appliance', 'roof', 'pest', 'landscaping', 'cleaning', 'locks', 'general', 'other'] as const;
export const WO_PRIORITIES = ['emergency', 'high', 'normal', 'low'] as const;
export const WO_CATEGORY_LABELS: Record<(typeof WO_CATEGORIES)[number], string> = {
  plumbing: 'Plumbing', electrical: 'Electrical', hvac: 'Heating and cooling', appliance: 'Appliance', roof: 'Roof', pest: 'Pests',
  landscaping: 'Yard', cleaning: 'Cleaning', locks: 'Locks and keys', general: 'General repair', other: 'Other',
};
export type ApprovalState = 'none' | 'pending' | 'approved' | 'declined';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
/** The job link is kept encrypted so staff can open or copy it again (QA DR-20); only its hash is looked up. */
const sealContext = (tenantId: string, workOrderId: string) => `job-link:${tenantId}:${workOrderId}`;
const who = (a: Actor) => a.userId ?? a.type;
function member(actor: Actor): string {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
}

async function event(tx: Tx, tenantId: string, workOrderId: string, kind: string, body: string, by: string, visibleToTenant = false) {
  await tx.execute(sql`insert into property.work_order_events (tenant_id, work_order_id, kind, body, by_who, visible_to_tenant, created_at)
    values (${tenantId}, ${workOrderId}, ${kind}, ${body.slice(0, 4000)}, ${by}, ${visibleToTenant}, clock_timestamp())`);
  // Anything a team member does on a job acknowledges it (the service target is about a person picking it up).
  const staff = !by.includes(':') && kind !== 'created';
  await tx.execute(sql`update property.work_orders set updated_at = now(),
    acknowledged_at = case when ${staff} then coalesce(acknowledged_at, now()) else acknowledged_at end,
    acknowledged_by = case when ${staff} then coalesce(acknowledged_by, ${by}) else acknowledged_by end where id = ${workOrderId}`);
}

type Wo = { id: string; number: string; property_id: string; lease_id: string | null; title: string; status: string; priority: string; vendor_party_id: string | null;
  estimate_minor: string | null; sealed: string | null; link_live: boolean; property: string; address: string; tenant_party_id: string | null; reported_by_party: string | null };

async function loadWo(tx: Tx, id: string, lock = false): Promise<Wo> {
  const [w] = await tx.execute<Wo>(sql`select w.id, w.number, w.property_id, w.lease_id, w.title, w.status, w.priority, w.vendor_party_id, w.estimate_minor::text,
      w.job_token_sealed as sealed, (w.job_token_hash is not null and w.job_token_expires > now() and w.vendor_response is distinct from 'declined') as link_live, p.name as property, p.line1 || ', ' || p.city as address, l.tenant_party_id, w.reported_by_party
    from property.work_orders w join property.properties p on p.id = w.property_id and p.tenant_id = w.tenant_id
    left join property.leases l on l.id = w.lease_id and l.tenant_id = w.tenant_id where w.id = ${id} ${lock ? sql`for update of w` : sql``}`);
  if (!w) throw new OrgError('Work order not found.', 'not_found');
  return w;
}

// --- approvals ------------------------------------------------------------------------------------

/** Which approvals spending this much at this property needs, by the settings. */
export async function approvalsNeededTx(tx: Tx, propertyId: string, amountMinor: number, emergency: boolean): Promise<('owner' | 'staff')[]> {
  const out: ('owner' | 'staff')[] = [];
  if (amountMinor <= 0) return out;
  const ownerLimit = await settingTx(tx, P.ownerApprovalMinor, propertyId);
  if (amountMinor > ownerLimit && !(emergency && (await settingTx(tx, P.emergencySkipsOwner, propertyId)))) out.push('owner');
  if (amountMinor > (await settingTx(tx, P.staffApprovalMinor))) out.push('staff');
  return out;
}

async function ownersOf(tx: Tx, propertyId: string) {
  return Array.from(await tx.execute<{ party_id: string }>(sql`select s.owner_party_id as party_id from property.ownership_sets o
    join property.ownership_shares s on s.ownership_set_id = o.id and s.tenant_id = o.tenant_id
    where o.property_id = ${propertyId} and o.effective @> current_date order by s.share_bp desc`), (r) => r.party_id);
}

/** Only approvals asked since the expected cost was last set count: an old "no" does not block a new, lower cost. */
const CURRENT = sql`(a.subject_type <> 'work_order' or a.requested_at >= coalesce((select x.cost_set_at from property.work_orders x where x.id = a.subject_id and x.tenant_id = a.tenant_id), '-infinity'))`;

/** Cancel open approvals for a subject (its amount changed, or it was cancelled). */
async function cancelApprovalsTx(tx: Tx, subjectType: 'work_order' | 'bill', subjectId: string, by: string) {
  await tx.execute(sql`update property.spend_approvals set status = 'cancelled', decided_by = ${by}, decided_via = 'system', decided_at = now()
    where subject_type = ${subjectType} and subject_id = ${subjectId} and status = 'pending'`);
}

/** Ask for whatever approvals this spending needs, and tell the people who give them. */
export async function requestApprovalsTx(tx: Tx, tenantId: string, actor: Actor, s: {
  subjectType: 'work_order' | 'bill'; subjectId: string; propertyId: string; amountMinor: number; what: string; emergency: boolean; job?: { number: string; title: string; property: string; workOrderId: string };
}) {
  const by = who(actor);
  await cancelApprovalsTx(tx, s.subjectType, s.subjectId, by);
  const levels = await approvalsNeededTx(tx, s.propertyId, s.amountMinor, s.emergency);
  for (const level of levels) {
    const [a] = await tx.execute<{ id: string }>(sql`insert into property.spend_approvals (tenant_id, subject_type, subject_id, property_id, level, amount_minor, what, requested_by)
      values (${tenantId}, ${s.subjectType}, ${s.subjectId}, ${s.propertyId}, ${level}, ${s.amountMinor}, ${s.what.slice(0, 300)}, ${by}) returning id`);
    if (level === 'owner') {
      if (s.job) await ownerReplyDueTx(tx, s.job.workOrderId, s.propertyId, s.emergency);
      for (const owner of await ownersOf(tx, s.propertyId)) {
        await notifyPartyTx(tx, tenantId, { type: 'prop_repair_approval', partyId: owner, key: `approval:${a!.id}:${owner}`, propertyId: s.propertyId, portal: 'owner',
          fields: { ...(s.job ? { portal_link: await ownerRepairLink(tx, s.job.workOrderId) } : {}), 'property.name': s.job?.property ?? '', 'job.title': s.job?.title ?? s.what, 'job.number': s.job?.number ?? '', 'repair.amount': usdText(s.amountMinor) } });
      }
    } else {
      await notifyApproversTx(tx, tenantId, { type: 'prop_approval_needed', key: `spend:${a!.id}`, path: '/maintenance', skipUser: actor.userId, what: `Spending of ${usdText(s.amountMinor)}: ${s.what}` });
    }
  }
  if (s.job && levels.length) await event(tx, tenantId, s.job.workOrderId, 'approval', `Approval asked of ${levels.map((l) => (l === 'owner' ? 'the owner' : 'a second team member')).join(' and ')} for ${usdText(s.amountMinor)}`, by);
  return levels;
}

/** Where approval stands for a subject: nothing needed, waiting, approved, or declined. */
export async function approvalStateTx(tx: Tx, subjectType: 'work_order' | 'bill', subjectId: string): Promise<ApprovalState> {
  const [r] = await tx.execute<{ pending: number; declined: number; approved: number }>(sql`select
    count(*) filter (where status = 'pending')::int as pending, count(*) filter (where status = 'declined')::int as declined,
    count(*) filter (where status = 'approved')::int as approved
    from property.spend_approvals a where a.subject_type = ${subjectType} and a.subject_id = ${subjectId} and ${CURRENT}`);
  return r!.pending ? 'pending' : r!.declined ? 'declined' : r!.approved ? 'approved' : 'none';
}

async function decideTx(tx: Tx, tenantId: string, actor: Actor, id: string, d: { decision: 'approved' | 'declined'; via: 'portal' | 'recorded' | 'staff'; by: string; note: string | null; level: 'owner' | 'staff' }) {
  const [a] = await tx.execute<{ subject_type: 'work_order' | 'bill'; subject_id: string; requested_by: string; level: string; amount_minor: string }>(sql`
    select subject_type, subject_id, requested_by, level, amount_minor::text from property.spend_approvals where id = ${id} and status = 'pending' for update`);
  if (!a || a.level !== d.level) throw new OrgError('This approval is not waiting for a decision.', 'conflict');
  if (d.level === 'staff' && a.requested_by === d.by) throw new OrgError('Someone other than the person who asked must approve.', 'forbidden');
  // An owner's answer taken by phone or email is recorded by someone other than the person who asked (QA JG-10).
  if (d.via === 'recorded' && a.requested_by === d.by) throw new OrgError("Someone other than the person who asked must record the owner's answer.", 'forbidden');
  await tx.execute(sql`update property.spend_approvals set status = ${d.decision}, decided_by = ${d.by}, decided_via = ${d.via}, decided_at = now(), note = ${d.note} where id = ${id}`);
  const woId = a.subject_type === 'work_order' ? a.subject_id
    : (await tx.execute<{ w: string | null }>(sql`select work_order_id as w from property.vendor_bills where id = ${a.subject_id}`))[0]?.w;
  const label = d.level === 'owner' ? (d.via === 'recorded' ? 'Owner (recorded by staff)' : 'Owner') : 'Second team member';
  if (woId) await event(tx, tenantId, woId, 'approval', `${label} ${d.decision} ${usdText(a.amount_minor)}${d.note ? `: ${d.note}` : ''}`, d.by);
  await audit(tx, tenantId, actor, { type: 'spend_approval', id }, `spend.${d.decision}`, { level: d.level, via: d.via });
  const go = a.subject_type === 'work_order' && (await approvalStateTx(tx, 'work_order', a.subject_id)) === 'approved';
  const vendorTold = go ? await goAheadTx(tx, tenantId, a.subject_id) : false;
  // The owner answered by themselves: the office hears at once, with what to do next.
  if (d.via === 'portal') {
    const [w] = woId ? await tx.execute<{ number: string; title: string }>(sql`select number, title from property.work_orders where id = ${woId}`) : [];
    const next = d.decision === 'declined' ? 'Change the cost or cancel the job' : a.subject_type === 'bill' ? 'The bill can be paid' : !go ? 'It still needs a second team member' : vendorTold ? 'The vendor was told to go ahead' : 'Send it to a vendor';
    await notifyApproversTx(tx, tenantId, { type: 'prop_approval_needed', key: `owner-answer:${id}`, path: woId ? `/maintenance/${woId}` : '/bills',
      what: `The owner ${d.decision} ${usdText(a.amount_minor)}${w ? ` for ${w.number} ${w.title}` : ''}${d.note ? ` (${d.note})` : ''}. ${next}` });
  }
}

// --- telling the owner and the vendor -------------------------------------------------------------

const ownerRepairLink = async (tx: Tx, workOrderId: string) => `${appUrl()}/owner/${await slugOf(tx)}/repairs/${workOrderId}`;

/** News about a repair to every owner of the home, by email. `key` makes each piece of news go once. */
async function tellOwnersTx(tx: Tx, tenantId: string, w: Wo, status: string, key: string) {
  const link = await ownerRepairLink(tx, w.id);
  for (const owner of await ownersOf(tx, w.property_id)) {
    await notifyPartyTx(tx, tenantId, { type: 'prop_repair_owner', partyId: owner, key: `repair-owner:${w.id}:${key}:${owner}`, propertyId: w.property_id, portal: 'owner',
      fields: { portal_link: link, 'job.title': w.title, 'job.number': w.number, 'job.status': status, 'property.name': w.property } });
  }
}

/** May work start? `quote`: no cost yet, so the vendor sends a price first. */
export type WorkState = 'quote' | 'waiting' | 'declined' | 'go';
async function workStateTx(tx: Tx, w: Pick<Wo, 'id' | 'estimate_minor'>): Promise<WorkState> {
  const s = await approvalStateTx(tx, 'work_order', w.id);
  return s === 'pending' ? 'waiting' : s === 'declined' ? 'declined' : w.estimate_minor === null ? 'quote' : 'go';
}

/**
 * The cost is agreed. When the owner's approval was not needed they are told it is going ahead; a vendor
 * who already has the job (they sent a price first) is told to start. Returns whether a vendor was told.
 */
async function goAheadTx(tx: Tx, tenantId: string, id: string): Promise<boolean> {
  const w = await loadWo(tx, id);
  const cost = Number(w.estimate_minor ?? 0);
  const [asked] = await tx.execute(sql`select 1 from property.spend_approvals a where a.subject_type = 'work_order' and a.subject_id = ${id} and a.level = 'owner' and a.status = 'approved' and ${CURRENT}`);
  if (!asked) {
    const limit = await settingTx(tx, P.ownerApprovalMinor, w.property_id);
    const urgent = w.priority === 'emergency';
    await tellOwnersTx(tx, tenantId, w, `${urgent ? 'is urgent and is' : 'is'} going ahead. Expected cost: ${usdText(cost)}. ${cost <= limit
      ? `This is within the ${usdText(limit)} we may spend on a repair without asking you first, so you do not need to do anything`
      : 'It could not wait, so we are fixing it now'}`, `go:${cost}`);
  }
  if (!w.vendor_party_id || !['assigned', 'scheduled'].includes(w.status) || !w.link_live || !w.sealed) return false;
  let token: string;
  try { token = decryptSecret(w.sealed, undefined, sealContext(tenantId, id)); } catch { return false; }
  await notifyPartyTx(tx, tenantId, { type: 'prop_job_go_ahead', partyId: w.vendor_party_id, key: `go:${id}:${hash(token).slice(0, 12)}:${cost}:${Date.now()}`, propertyId: w.property_id, portal: null,
    fields: { 'job.number': w.number, 'job.title': w.title, 'job.address': w.address, job_link: `${appUrl()}/job/${token}`, 'property.name': w.property } });
  await event(tx, tenantId, id, 'vendor', 'The vendor was told to go ahead', 'system');
  return true;
}

const decision = z.enum(['approved', 'declined']);
const note = z.string().trim().max(1000).nullish().transform((v) => v || null);

/** A second team member approves or declines. */
export function decideStaffApproval(db: Db, tenantId: string, actor: Actor, id: string, input: { decision: string; note?: string | null }) {
  return run(db, tenantId, async (tx) => decideTx(tx, tenantId, actor, id, { decision: decision.parse(input.decision), note: note.parse(input.note), via: 'staff', by: member(actor), level: 'staff' }));
}

/** Staff record what the owner said on the phone or by email. A note is required. */
export function recordOwnerApproval(db: Db, tenantId: string, actor: Actor, id: string, input: { decision: string; note: string }) {
  return run(db, tenantId, async (tx) => {
    const n = z.string().trim().min(3, 'Say how the owner told you.').max(1000).parse(input.note);
    return decideTx(tx, tenantId, actor, id, { decision: decision.parse(input.decision), note: n, via: 'recorded', by: member(actor), level: 'owner' });
  });
}

/** The owner decides in their portal. Only an owner of the property may. */
export function ownerDecideApproval(db: Db, tenantId: string, partyId: string, id: string, input: { decision: string; note?: string | null }) {
  return run(db, tenantId, async (tx) => {
    const [a] = await tx.execute<{ property_id: string }>(sql`select property_id from property.spend_approvals where id = ${id} and level = 'owner'`);
    if (!a || !(await ownersOf(tx, a.property_id)).includes(partyId)) throw new OrgError('Not found.', 'not_found');
    return decideTx(tx, tenantId, { type: 'customer' }, id, { decision: decision.parse(input.decision), note: note.parse(input.note), via: 'portal', by: `owner:${partyId}`, level: 'owner' });
  });
}

// --- work orders ----------------------------------------------------------------------------------

const createSchema = z.object({
  propertyId: z.uuid(),
  leaseId: z.uuid().nullish(),
  title: z.string().trim().min(3, 'Say what needs fixing.').max(200),
  description: z.string().trim().max(4000).nullish().transform((v) => v || null),
  category: z.enum(WO_CATEGORIES).default('general'),
  priority: z.enum(WO_PRIORITIES).default('normal'),
  source: z.enum(['staff', 'tenant', 'owner', 'inspection']).default('staff'),
  reportedByParty: z.uuid().nullish(),
  // $0 means no estimate yet (QA AM-13); $1,000,000 is the most one repair can be.
  estimateMinor: z.number().int().min(0).max(100_000_000, 'Up to $1,000,000.').nullish().transform((v) => v || null),
  entryNote: z.string().trim().max(1000).nullish().transform((v) => v || null),
  requestKey: z.uuid().nullish(),
});

export async function createWorkOrderTx(tx: Tx, tenantId: string, actor: Actor, input: z.input<typeof createSchema>) {
  const w = createSchema.parse(input);
  const [p] = await tx.execute<{ lease: string | null }>(sql`select (select id from property.leases l where l.property_id = p.id and l.status = 'active' order by l.created_at desc limit 1) as lease
    from property.properties p where p.id = ${w.propertyId}`);
  if (!p) throw new OrgError('Property not found.', 'not_found');
  const [num] = await tx.execute<{ n: string }>(sql`select app_next_number('work_order', 'WO-', 5) as n`);
  const [row] = await tx.execute<{ id: string }>(sql`insert into property.work_orders
      (tenant_id, number, property_id, lease_id, title, description, category, priority, source, reported_by_party, entry_note, request_key, created_by)
    values (${tenantId}, ${num!.n}, ${w.propertyId}, ${w.leaseId ?? p.lease}, ${w.title}, ${w.description}, ${w.category}, ${w.priority}, ${w.source},
      ${w.reportedByParty ?? null}, ${w.entryNote}, ${w.requestKey ?? null}, ${who(actor)}) returning id`);
  const id = row!.id;
  await event(tx, tenantId, id, 'created', `Reported${w.source !== 'staff' ? ` by the ${w.source}` : ''}: ${w.title}`, who(actor), true);
  await audit(tx, tenantId, actor, { type: 'work_order', id }, 'work_order.created', { number: num!.n, priority: w.priority });
  if (w.priority === 'emergency') await notifyApproversTx(tx, tenantId, { type: 'prop_approval_needed', key: `emergency:${id}`, path: `/maintenance/${id}`, what: `Emergency repair ${num!.n}: ${w.title}` });
  // A job a team member enters is picked up already; one from a tenant or owner waits for someone to acknowledge it.
  await serviceTargetsTx(tx, tenantId, id, { number: num!.n, title: w.title, priority: w.priority, acknowledgedBy: actor.type === 'user' && actor.userId ? actor.userId : null });
  if (w.estimateMinor) await estimateTx(tx, tenantId, actor, id, w.estimateMinor);
  return { id, number: num!.n };
}

export function createWorkOrder(db: Db, tenantId: string, actor: Actor, input: z.input<typeof createSchema>) {
  return run(db, tenantId, (tx) => createWorkOrderTx(tx, tenantId, actor, input));
}

async function estimateTx(tx: Tx, tenantId: string, actor: Actor, id: string, amountMinor: number) {
  const w = await loadWo(tx, id, true);
  if (w.status === 'completed' || w.status === 'cancelled') throw new OrgError('This job is closed.', 'conflict');
  const before = await workStateTx(tx, w);
  const needed = await approvalsNeededTx(tx, w.property_id, amountMinor, w.priority === 'emergency');
  // Already approved for at least this much: the approval stands.
  const have = before === 'go' ? Array.from(await tx.execute<{ level: 'owner' | 'staff' }>(sql`select a.level from property.spend_approvals a
    where a.subject_type = 'work_order' and a.subject_id = ${id} and a.status = 'approved' and ${CURRENT}`), (r) => r.level) : [];
  const stands = have.length > 0 && amountMinor <= Number(w.estimate_minor) && needed.every((l) => have.includes(l));
  await tx.execute(sql`update property.work_orders set estimate_minor = ${amountMinor}, cost_set_at = case when ${stands} then cost_set_at else now() end where id = ${id}`);
  await event(tx, tenantId, id, 'estimate', `Expected cost set to ${usdText(amountMinor)}`, who(actor));
  if (stands) return [];
  const asked = await requestApprovalsTx(tx, tenantId, actor, { subjectType: 'work_order', subjectId: id, propertyId: w.property_id, amountMinor, what: `${w.number} ${w.title}`,
    emergency: w.priority === 'emergency', job: { number: w.number, title: w.title, property: w.property, workOrderId: id } });
  if (!asked.length && before !== 'go') await goAheadTx(tx, tenantId, id);
  return asked;
}

const assessSchema = z.object({
  urgent: z.boolean({ error: 'Choose: is it urgent?' }),
  /** Empty: the cost is not known yet, so a vendor is asked for a price first. */
  estimateMinor: z.number().int().positive('Enter a cost above $0, or leave it empty.').max(100_000_000, 'Up to $1,000,000.').nullable(),
});

/**
 * The office checks a request: is it really urgent, and what will it cost. The tenant's tick is only a
 * claim; this decides. The cost then sets the path: within the limit it goes ahead and the owner is told,
 * above it the owner is asked.
 */
export function assessWorkOrder(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof assessSchema>) {
  const a = assessSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const w = await loadWo(tx, id, true);
    if (w.status === 'completed' || w.status === 'cancelled') throw new OrgError('This job is closed.', 'conflict');
    const priority = a.urgent ? 'emergency' : w.priority === 'emergency' ? 'normal' : w.priority;
    await tx.execute(sql`update property.work_orders set priority = ${priority}, assessed_at = now() where id = ${id}`);
    await event(tx, tenantId, id, 'status', `Checked by the office: ${a.urgent ? 'urgent' : 'not urgent'}`, by, true);
    const cost = a.estimateMinor ?? (priority !== w.priority && w.estimate_minor !== null ? Number(w.estimate_minor) : null);
    const asked = cost === null ? [] : await estimateTx(tx, tenantId, actor, id, cost);
    await audit(tx, tenantId, actor, { type: 'work_order', id }, 'work_order.assessed', { urgent: a.urgent, estimateMinor: cost });
    return { asked, cost };
  });
}

/** Set or change the expected cost. Asks for approvals again if the rules need them. */
export function setEstimate(db: Db, tenantId: string, actor: Actor, id: string, amountMinor: number) {
  return run(db, tenantId, (tx) => estimateTx(tx, tenantId, actor, id, z.number().int().positive('Enter an estimate above $0.').max(100_000_000, 'Up to $1,000,000.').parse(amountMinor)));
}

/** Send the job to a vendor with a private link. Returns the link. */
export function assignVendor(db: Db, tenantId: string, actor: Actor, id: string, input: { vendorPartyId: string; scheduledOn?: string | null }) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const w = await loadWo(tx, id, true);
    if (w.status === 'completed' || w.status === 'cancelled') throw new OrgError('This job is closed.', 'conflict');
    const state = await approvalStateTx(tx, 'work_order', id);
    if (state === 'pending') throw new OrgError('This job is waiting for approval.', 'conflict');
    if (state === 'declined') throw new OrgError('This job was declined. Change the estimate to ask again.', 'conflict');
    const block = await vendorBlockTx(tx, z.uuid().parse(input.vendorPartyId), 'job');
    if (block) throw new OrgError(block, 'invalid');
    const token = randomBytes(24).toString('base64url');
    const days = await settingTx(tx, P.jobLinkDays);
    const scheduled = input.scheduledOn ? z.iso.date().parse(input.scheduledOn) : null;
    if (scheduled) await notPastTx(tx, scheduled);
    // A new send starts a fresh answer and estimate from the vendor.
    await tx.execute(sql`update property.work_orders set vendor_party_id = ${input.vendorPartyId}, status = ${scheduled ? 'scheduled' : 'assigned'}, scheduled_on = ${scheduled},
      job_token_hash = ${hash(token)}, job_token_sealed = ${encryptSecret(token, undefined, sealContext(tenantId, id))}, job_token_expires = now() + make_interval(days => ${days}::int),
      vendor_response = null, vendor_responded_at = null, vendor_decline_reason = null, vendor_estimate_minor = null, vendor_estimate_note = null,
      vendor_arrived_at = null, work_done_at = null, work_done_note = null, vendor_escalated_at = null where id = ${id}`);
    const [v] = await tx.execute<{ name: string }>(sql`select display_name as name from public.customers where id = ${input.vendorPartyId}`);
    await event(tx, tenantId, id, 'assigned', `Sent to ${v!.name}${scheduled ? ` for ${dateText(scheduled)}` : ''}`, by, true);
    const link = `${appUrl()}/job/${token}`;
    await notifyPartyTx(tx, tenantId, { type: 'prop_job_assigned', partyId: input.vendorPartyId, key: `job:${id}:${hash(token).slice(0, 12)}`, propertyId: w.property_id, portal: null,
      fields: { 'job.number': w.number, 'job.title': w.title, 'job.address': w.address, job_link: link, 'property.name': w.property,
        // One instruction per email (QA DR-06): price first, or go ahead; never both.
        'job.note': w.estimate_minor === null ? 'Please send us your price first, on the job page. Do not start the work until we tell you to go ahead.' : '',
        'job.steps': w.estimate_minor === null ? 'Open the job to see the details and photos and send your price' : 'Open the job to see the details and photos, set the date, mark it done and send your invoice' } });
    if (scheduled) await tellBookedTx(tx, tenantId, w, scheduled);
    await audit(tx, tenantId, actor, { type: 'work_order', id }, 'work_order.assigned', { vendor: input.vendorPartyId });
    return link;
  });
}

/** The tenant hears about every visit; the owner once the cost is agreed (a visit to give a price is not the repair). */
async function tellBookedTx(tx: Tx, tenantId: string, w: Wo, day: string) {
  await tellTenantTx(tx, tenantId, w, `is scheduled for ${dateText(day)}`, `scheduled:${day}`);
  if ((await workStateTx(tx, w)) === 'go') await tellOwnersTx(tx, tenantId, w, `is booked for ${dateText(day)}`, `scheduled:${day}`);
}

async function tellTenantTx(tx: Tx, tenantId: string, w: Wo, status: string, key: string) {
  const party = w.reported_by_party ?? w.tenant_party_id;
  if (!party) return;
  await notifyPartyTx(tx, tenantId, { type: 'prop_repair_update', partyId: party, key: `repair:${w.id}:${key}`, propertyId: w.property_id, portal: 'tenant',
    fields: { 'job.title': w.title, 'job.status': status, 'property.name': w.property, 'job.number': w.number } });
}

/** A visit is booked for today or later (QA AM-G-08). */
async function notPastTx(tx: Tx, day: string) {
  const [p] = await tx.execute<{ past: boolean }>(sql`select ${day}::date < current_date as past`);
  if (p!.past) throw new OrgError('That date has passed: pick today or a later day.', 'invalid');
}

async function scheduleTx(tx: Tx, tenantId: string, id: string, day: string, by: string) {
  const w = await loadWo(tx, id, true);
  if (!w.vendor_party_id || !['assigned', 'scheduled'].includes(w.status)) throw new OrgError('Send the job to a vendor first.', 'conflict');
  await mayWorkTx(tx, w, by);
  const d = z.iso.date().parse(day);
  await notPastTx(tx, d);
  await tx.execute(sql`update property.work_orders set status = 'scheduled', scheduled_on = ${d} where id = ${id}`);
  await event(tx, tenantId, id, 'status', `Scheduled for ${dateText(d)}`, by, true);
  await tellBookedTx(tx, tenantId, w, d);
}

/** No visit or finished work while the owner is still deciding, or after they said no. */
async function mayWorkTx(tx: Tx, w: Wo, by: string): Promise<WorkState> {
  const state = await workStateTx(tx, w);
  const vendor = by.startsWith('vendor:');
  if (state === 'waiting') throw new OrgError(vendor ? 'The office is waiting for approval of the cost. We will tell you when to go ahead.' : 'This job is waiting for approval of the cost.', 'conflict');
  if (state === 'declined') throw new OrgError(vendor ? 'The cost was not approved. Please call the office before doing any work.' : 'The cost was declined. Change the cost or cancel the job.', 'conflict');
  return state;
}

export const PROOF_PHOTOS_MAX = 3;
export type FinishedProof = { photos?: UploadedFile[]; noPhotoReason?: string | null };

async function completeTx(tx: Tx, tenantId: string, id: string, text: string | null, by: string, proof: FinishedProof) {
  const w = await loadWo(tx, id, true);
  if (w.status === 'completed' || w.status === 'cancelled') throw new OrgError('This job is already closed.', 'conflict');
  const fromVendor = by.startsWith('vendor:');
  const state = await mayWorkTx(tx, w, by);
  if (state === 'quote' && fromVendor) throw new OrgError('Send your price first and wait for the office to confirm it.', 'conflict');
  const photos = proof.photos ?? [];
  const why = z.string().trim().max(300).nullish().transform((v) => v || null).parse(proof.noPhotoReason);
  if (photos.length > PROOF_PHOTOS_MAX) throw new OrgError(`Add up to ${PROOF_PHOTOS_MAX} photos.`, 'invalid');
  if (!photos.length && fromVendor) throw new OrgError('Add a photo of the finished work.', 'invalid');
  if (!photos.length && (why?.length ?? 0) < 3) throw new OrgError('Add a photo of the finished work, or say why there is none.', 'invalid');
  for (const [i, p] of photos.entries()) {
    if (!p.mime.startsWith('image/')) throw new OrgError('Photos only, please.', 'invalid');
    await uploadDocumentTx(tx, tenantId, { type: fromVendor ? 'customer' : 'user', userId: by },
      { subjectType: 'work_order', subjectId: id, kind: 'photo', title: `Finished work ${i + 1}`, shareOwner: true, proof: true }, p);
  }
  if (!photos.length) await event(tx, tenantId, id, 'status', `Finished without a photo: ${why}`, by);
  const vendor = by.startsWith('vendor:');
  await tx.execute(sql`update property.work_orders set status = 'completed', completed_at = now(), completion_note = ${text}, tenant_confirmation = null, tenant_confirmed_at = null,
    work_done_at = case when ${vendor} then now() else coalesce(work_done_at, now()) end, work_done_note = case when ${vendor} then ${text} else coalesce(work_done_note, ${text}) end where id = ${id}`);
  await event(tx, tenantId, id, 'status', `Marked done${text ? `: ${text}` : ''}`, by, true);
  await tellTenantTx(tx, tenantId, w, 'is done. Please tell us in your portal if it is fixed', `done:${Date.now()}`);
  const seen = photos.length ? `. ${photos.length === 1 ? 'A photo of the finished work is' : `${photos.length} photos of the finished work are`} in your portal` : '';
  await tellOwnersTx(tx, tenantId, w, `is done${text ? `: ${noStop(text)}` : ''}${seen}`, `done:${Date.now()}`);
}

const noStop = (s: string) => s.replace(/[.\s]+$/, '');

export function scheduleWorkOrder(db: Db, tenantId: string, actor: Actor, id: string, day: string) {
  return run(db, tenantId, (tx) => scheduleTx(tx, tenantId, id, day, member(actor)));
}

/** A team member closes the job with a photo of the finished work, or a reason there is none. */
export function completeWorkOrder(db: Db, tenantId: string, actor: Actor, id: string, text: string | null, proof: FinishedProof) {
  return run(db, tenantId, (tx) => completeTx(tx, tenantId, id, note.parse(text), member(actor), proof));
}

export function cancelWorkOrder(db: Db, tenantId: string, actor: Actor, id: string, reason: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const why = z.string().trim().min(3, 'Say why.').max(300).parse(reason);
    const w = await loadWo(tx, id, true);
    if (w.status === 'completed' || w.status === 'cancelled') throw new OrgError('This job is already closed.', 'conflict');
    const [bill] = await tx.execute(sql`select 1 from property.vendor_bills where work_order_id = ${id} and status in ('in_batch','paid')`);
    if (bill) throw new OrgError('A bill for this job is being paid or paid. Mark the job done instead.', 'conflict');
    await cancelApprovalsTx(tx, 'work_order', id, by);
    await tx.execute(sql`update property.work_orders set status = 'cancelled', cancel_reason = ${why}, job_token_hash = null, job_token_sealed = null where id = ${id}`);
    await event(tx, tenantId, id, 'status', `Cancelled: ${why}`, by, true);
    const closed = `was closed by the office: ${noStop(why)}`;
    await tellTenantTx(tx, tenantId, w, closed, 'cancelled');
    // Owners hear only about repairs they were told of or asked about.
    if (w.estimate_minor !== null) await tellOwnersTx(tx, tenantId, w, closed, 'cancelled');
    await audit(tx, tenantId, actor, { type: 'work_order', id }, 'work_order.cancelled', { reason: why });
  });
}

export function addWorkOrderNote(db: Db, tenantId: string, actor: Actor, id: string, body: string, visibleToTenant = false) {
  return run(db, tenantId, async (tx) => {
    await loadWo(tx, id);
    await event(tx, tenantId, id, 'note', z.string().trim().min(1).max(4000).parse(body), member(actor), visibleToTenant);
  });
}

// --- lists ----------------------------------------------------------------------------------------

export type WorkOrderRow = {
  id: string; number: string; title: string; category: string; priority: string; status: string; source: string; property: string; propertyId: string;
  vendor: string | null; estimate: string | null; scheduledOn: string | null; createdAt: string; approval: ApprovalState; billed: string;
};

export function listWorkOrders(db: Db, tenantId: string, filter: { open?: boolean; propertyId?: string } = {}) {
  return run(db, tenantId, async (tx) => Array.from(await tx.execute<WorkOrderRow>(sql`
    select w.id, w.number, w.title, w.category, w.priority, w.status, w.source, p.name as property, p.id as "propertyId", c.display_name as vendor,
      w.estimate_minor::text as estimate, w.scheduled_on::text as "scheduledOn", w.created_at::text as "createdAt",
      case when exists (select 1 from property.spend_approvals a where a.subject_type = 'work_order' and a.subject_id = w.id and a.status = 'pending' and ${CURRENT}) then 'pending'
        when exists (select 1 from property.spend_approvals a where a.subject_type = 'work_order' and a.subject_id = w.id and a.status = 'declined' and ${CURRENT}) then 'declined'
        when exists (select 1 from property.spend_approvals a where a.subject_type = 'work_order' and a.subject_id = w.id and a.status = 'approved' and ${CURRENT}) then 'approved' else 'none' end as approval,
      coalesce((select sum(b.amount_minor + b.markup_minor) from property.vendor_bills b where b.work_order_id = w.id and b.status <> 'void'), 0)::text as billed
    from property.work_orders w join property.properties p on p.id = w.property_id and p.tenant_id = w.tenant_id
    left join public.customers c on c.id = w.vendor_party_id and c.tenant_id = w.tenant_id
    where true ${filter.open ? sql`and w.status not in ('completed','cancelled')` : sql``} ${filter.propertyId ? sql`and w.property_id = ${filter.propertyId}` : sql``}
    order by case w.priority when 'emergency' then 0 when 'high' then 1 when 'normal' then 2 else 3 end, w.created_at desc limit 500`)));
}

export function workOrderDetail(db: Db, tenantId: string, id: string) {
  return run(db, tenantId, async (tx) => {
    const [w] = await tx.execute<WorkOrderRow & { description: string | null; entryNote: string | null; completionNote: string | null; leaseId: string | null; tenant: string | null; vendorPartyId: string | null; linkExpires: string | null; hasLink: boolean;
      sealed: string | null; vendorResponse: 'accepted' | 'declined' | null; vendorRespondedAt: string | null; vendorDeclineReason: string | null; vendorEstimate: string | null; vendorEstimateNote: string | null; assessed: boolean; held: string }>(sql`
      select w.id, w.number, w.title, w.description, (w.assessed_at is not null) as assessed,
        coalesce((select sum(b.balance_minor - coalesce((select sum(h.amount_minor) from platform.fund_holds h where h.account_id = b.account_id and h.dim_key = b.dim_key and h.released_at is null), 0))
          from platform.ledger_balances b join platform.ledger_accounts la on la.id = b.account_id and la.tenant_id = b.tenant_id where la.code = '2000' and b.subject_id = w.property_id::text), 0)::text as held, w.category, w.priority, w.status, w.source, p.name as property, p.id as "propertyId", c.display_name as vendor,
        w.vendor_party_id as "vendorPartyId", w.estimate_minor::text as estimate, w.scheduled_on::text as "scheduledOn", w.created_at::text as "createdAt",
        w.entry_note as "entryNote", w.completion_note as "completionNote", w.lease_id as "leaseId", t.display_name as tenant,
        w.job_token_expires::text as "linkExpires", (w.job_token_hash is not null and w.job_token_expires > now()) as "hasLink", w.job_token_sealed as sealed,
        w.vendor_response as "vendorResponse", w.vendor_responded_at::text as "vendorRespondedAt", w.vendor_decline_reason as "vendorDeclineReason",
        w.vendor_estimate_minor::text as "vendorEstimate", w.vendor_estimate_note as "vendorEstimateNote"
      from property.work_orders w join property.properties p on p.id = w.property_id and p.tenant_id = w.tenant_id
      left join public.customers c on c.id = w.vendor_party_id and c.tenant_id = w.tenant_id
      left join property.leases l on l.id = w.lease_id and l.tenant_id = w.tenant_id
      left join public.customers t on t.id = l.tenant_party_id and t.tenant_id = l.tenant_id
      where w.id = ${id}`);
    if (!w) return null;
    const approval = await approvalStateTx(tx, 'work_order', id);
    const events = Array.from(await tx.execute<{ id: string; kind: string; body: string; by: string; at: string; tenant: boolean }>(sql`
      select e.id, e.kind, e.body, coalesce(u.name, case when e.by_who like 'vendor:%' then 'Vendor' when e.by_who like 'owner:%' then 'Owner' when e.by_who like 'tenant:%' then 'Tenant' else e.by_who end) as by,
        e.created_at::text as at, e.visible_to_tenant as tenant
      from property.work_order_events e left join public.users u on u.id = e.by_who where e.work_order_id = ${id} order by e.created_at, e.id`));
    const approvals = Array.from(await tx.execute<ApprovalRow>(sql`${APPROVAL_SELECT} where a.subject_type = 'work_order' and a.subject_id = ${id} order by a.requested_at`));
    // Links sent before the link was kept (or a key that is gone) simply show no link: send again to get one.
    let jobLink: string | null = null;
    if (w.hasLink && w.sealed) {
      try { jobLink = `${appUrl()}/job/${decryptSecret(w.sealed, undefined, sealContext(tenantId, id))}`; } catch { jobLink = null; }
    }
    const { sealed: _sealed, ...rest } = w;
    const limits = { owner: await settingTx(tx, P.ownerApprovalMinor, w.propertyId), urgentSkips: await settingTx(tx, P.emergencySkipsOwner, w.propertyId) };
    return { ...rest, jobLink, approval, events, approvals, limits };
  });
}

export type ApprovalRow = { id: string; level: 'owner' | 'staff'; amount: string; what: string; status: string; requestedBy: string; requestedByName: string; requestedAt: string;
  decidedVia: string | null; decidedAt: string | null; note: string | null; property: string; subjectType: string; subjectId: string; workOrderId: string | null };

const APPROVAL_SELECT = sql`
  select a.id, a.level, a.amount_minor::text as amount, a.what, a.status, a.requested_by as "requestedBy", coalesce(u.name, a.requested_by) as "requestedByName",
    a.requested_at::text as "requestedAt", a.decided_via as "decidedVia", a.decided_at::text as "decidedAt", a.note, p.name as property,
    a.subject_type as "subjectType", a.subject_id as "subjectId",
    case when a.subject_type = 'work_order' then a.subject_id else (select b.work_order_id from property.vendor_bills b where b.id = a.subject_id) end as "workOrderId"
  from property.spend_approvals a join property.properties p on p.id = a.property_id and p.tenant_id = a.tenant_id
  left join public.users u on u.id = a.requested_by`;

/** Approvals waiting for a decision. */
export function pendingApprovals(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => Array.from(await tx.execute<ApprovalRow>(sql`${APPROVAL_SELECT} where a.status = 'pending' order by a.requested_at`)));
}

// --- the vendor's job link ------------------------------------------------------------------------

async function byToken(db: Db, token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const [r] = await db.execute<{ tenant_id: string; work_order_id: string; declined: boolean }>(sql`select * from property.job_for_token(${hash(token)})`);
  return openLinkOnly(db, r);
}

/** For photos and invoices: a link whose vendor turned the job down no longer takes them. */
async function activeJobRef(db: Db, token: string) {
  const r = await byToken(db, token);
  if (r?.declined) throw new OrgError('You turned this job down, so it can no longer be changed here. Call the office if that was a mistake.', 'conflict');
  return r;
}

/** What the vendor sees on the job link, or null when the link is wrong, expired or the job was cancelled. */
export async function jobForVendor(db: Db, token: string) {
  const ref = await byToken(db, token);
  if (!ref) return null;
  return run(db, ref.tenant_id, async (tx) => {
    const [j] = await tx.execute<{ id: string; number: string; title: string; description: string | null; category: string; priority: string; status: string;
      scheduled_on: string | null; entry_note: string | null; address: string; property: string; property_id: string; tenant: string | null; tenant_phone: string | null;
      business: string; business_phone: string | null; vendor: string; vendor_party_id: string;
      vendor_response: 'accepted' | 'declined' | null; vendor_decline_reason: string | null; vendor_estimate: string | null; vendor_estimate_note: string | null; vendor_arrived_at: string | null; estimate_minor: string | null }>(sql`
      select w.id, w.number, w.title, w.description, w.estimate_minor::text, w.category, w.priority, w.status, w.scheduled_on::text, w.entry_note,
        p.line1 || ', ' || p.city as address, p.name as property, p.id as property_id, t.display_name as tenant, t.phone as tenant_phone,
        tn.name as business, tn.phone as business_phone, v.display_name as vendor, w.vendor_party_id,
        w.vendor_response, w.vendor_decline_reason, w.vendor_estimate_minor::text as vendor_estimate, w.vendor_estimate_note, to_char(w.vendor_arrived_at, 'YYYY-MM-DD HH24:MI') as vendor_arrived_at
      from property.work_orders w join property.properties p on p.id = w.property_id and p.tenant_id = w.tenant_id
      join public.tenants tn on tn.id = w.tenant_id
      join public.customers v on v.id = w.vendor_party_id and v.tenant_id = w.tenant_id
      left join property.leases l on l.id = w.lease_id and l.tenant_id = w.tenant_id
      left join public.customers t on t.id = l.tenant_party_id and t.tenant_id = l.tenant_id
      where w.id = ${ref.work_order_id}`);
    if (!j) return null;
    const showTenant = await settingTx(tx, P.vendorSeesTenant, j.property_id);
    const bills = Array.from(await tx.execute<{ invoice: string | null; amount: string; status: string }>(sql`
      select invoice_number as invoice, amount_minor::text as amount, status from property.vendor_bills where work_order_id = ${j.id} and vendor_party_id = ${j.vendor_party_id} and status <> 'void' order by created_at`));
    const photos = Array.from(await tx.execute<{ id: string; title: string; mine: boolean; proof: boolean }>(sql`select d.id, d.title, d.created_by like 'vendor:%' as mine, d.proof
      from property.documents d where d.subject_type = 'work_order' and d.subject_id = ${j.id} and d.kind = 'photo' and d.removed_at is null order by d.created_at limit 30`));
    const work = await workStateTx(tx, j);
    // The office's own number is not the vendor's business.
    const { estimate_minor: _cost, ...shown } = j;
    return { tenantId: ref.tenant_id, ...shown, work, photos, tenant: showTenant ? j.tenant : null, tenant_phone: showTenant ? j.tenant_phone : null, bills };
  });
}

/** A photo of the job for the vendor holding the link, or null. */
export async function jobPhotoFile(db: Db, token: string, documentId: string) {
  const ref = await byToken(db, token);
  if (!ref || ref.declined) return null;
  const fileId = await run(db, ref.tenant_id, async (tx) => (await tx.execute<{ f: string }>(sql`select file_id as f from property.documents
    where id = ${documentId} and subject_type = 'work_order' and subject_id = ${ref.work_order_id} and kind = 'photo' and removed_at is null`))[0]?.f);
  const file = fileId ? await getFile(db, ref.tenant_id, fileId) : null;
  const bytes = file ? await readFileBytes(file) : null;
  return file && bytes ? { filename: file.filename, mime: file.mime, bytes } : null;
}

/** The vendor on the link, refusing work once they have turned the job down. */
async function vendorOnJob(tx: Tx, workOrderId: string) {
  const [w] = await tx.execute<{ vendor_party_id: string; vendor_response: string | null }>(sql`
    select vendor_party_id, vendor_response from property.work_orders where id = ${workOrderId} for update`);
  if (w!.vendor_response === 'declined') throw new OrgError('You turned this job down, so it can no longer be changed here. Call the office if that was a mistake.', 'conflict');
  return `vendor:${w!.vendor_party_id}`;
}

export async function vendorScheduleJob(db: Db, token: string, day: string) {
  const ref = await byToken(db, token);
  if (!ref) throw new OrgError('This link no longer works.', 'not_found');
  return run(db, ref.tenant_id, async (tx) => {
    const by = await vendorOnJob(tx, ref.work_order_id);
    await scheduleTx(tx, ref.tenant_id, ref.work_order_id, day, by);
    // Picking a date is taking the job.
    await tx.execute(sql`update property.work_orders set vendor_response = 'accepted', vendor_responded_at = coalesce(vendor_responded_at, now())
      where id = ${ref.work_order_id} and vendor_response is null`);
  });
}

const respondSchema = z.discriminatedUnion('answer', [
  z.object({ answer: z.literal('accept') }),
  z.object({ answer: z.literal('decline'), reason: z.string().trim().min(3, 'Say briefly why, so the office can find someone else.').max(500) }),
]);

/** The vendor takes the job or turns it down (QA DR-20). Turning it down puts the job back for the office to send again. */
export async function vendorRespondJob(db: Db, token: string, input: z.input<typeof respondSchema>) {
  const r = respondSchema.parse(input);
  const ref = await byToken(db, token);
  if (!ref) throw new OrgError('This link no longer works.', 'not_found');
  return run(db, ref.tenant_id, async (tx) => {
    const w = await loadWo(tx, ref.work_order_id, true);
    const by = await vendorOnJob(tx, w.id);
    if (w.status === 'completed' || w.status === 'cancelled') throw new OrgError('This job is closed.', 'conflict');
    if (r.answer === 'accept') {
      await tx.execute(sql`update property.work_orders set vendor_response = 'accepted', vendor_responded_at = now() where id = ${w.id}`);
      await event(tx, ref.tenant_id, w.id, 'vendor', 'The vendor accepted the job', by);
      return;
    }
    await tx.execute(sql`update property.work_orders set vendor_response = 'declined', vendor_responded_at = now(), vendor_decline_reason = ${r.reason},
      status = 'open', scheduled_on = null where id = ${w.id}`);
    await event(tx, ref.tenant_id, w.id, 'vendor', `The vendor turned the job down: ${r.reason}`, by);
    await notifyApproversTx(tx, ref.tenant_id, { type: 'prop_approval_needed', key: `declined:${w.id}:${Date.now()}`, path: `/maintenance/${w.id}`, what: `A vendor turned down ${w.number} ${w.title}. ${(await tx.execute<{ b: string | null }>(sql`select backup_vendor_party_id::text as b from property.work_orders where id = ${w.id}`))[0]?.b ? 'Send it to the backup vendor' : 'Send it to another vendor'}` });
  });
}

const vendorEstimateSchema = z.object({
  amountMinor: z.number().int().positive('Enter an amount above $0.').max(100_000_000, 'Up to $1,000,000.'),
  note: z.string().trim().max(1000).nullish().transform((v) => v || null),
});

/**
 * The vendor's quote for the job. It is shown to the office, who decide whether to use it as the
 * expected cost (which may need the owner's approval); the vendor's number alone never approves spending.
 */
export async function vendorSendEstimate(db: Db, token: string, input: z.input<typeof vendorEstimateSchema>) {
  const e = vendorEstimateSchema.parse(input);
  const ref = await byToken(db, token);
  if (!ref) throw new OrgError('This link no longer works.', 'not_found');
  return run(db, ref.tenant_id, async (tx) => {
    const w = await loadWo(tx, ref.work_order_id, true);
    const by = await vendorOnJob(tx, w.id);
    if (w.status === 'completed' || w.status === 'cancelled') throw new OrgError('This job is closed.', 'conflict');
    await tx.execute(sql`update property.work_orders set vendor_estimate_minor = ${e.amountMinor}, vendor_estimate_note = ${e.note} where id = ${w.id}`);
    await event(tx, ref.tenant_id, w.id, 'vendor', `The vendor's estimate: ${usdText(e.amountMinor)}${e.note ? ` (${e.note})` : ''}`, by);
    await notifyApproversTx(tx, ref.tenant_id, { type: 'prop_approval_needed', key: `vendor-estimate:${w.id}:${e.amountMinor}`, path: `/maintenance/${w.id}`, what: `The vendor sent an estimate of ${usdText(e.amountMinor)} for ${w.number}. Check it and set the expected cost` });
  });
}

/** The vendor finishes the job. A photo of the finished work is always needed: the owner sees it. */
export async function vendorCompleteJob(db: Db, token: string, text: string | null, photos: UploadedFile[]) {
  const ref = await byToken(db, token);
  if (!ref) throw new OrgError('This link no longer works.', 'not_found');
  return run(db, ref.tenant_id, async (tx) => {
    const by = await vendorOnJob(tx, ref.work_order_id);
    await completeTx(tx, ref.tenant_id, ref.work_order_id, note.parse(text), by, { photos });
    await notifyApproversTx(tx, ref.tenant_id, { type: 'prop_approval_needed', key: `done:${ref.work_order_id}:${Date.now()}`, path: `/maintenance/${ref.work_order_id}`, what: 'A vendor marked a job done. Check it and enter the bill' });
  });
}

/** The vendor says they are at the property (the arrival time is kept for the job record). */
export async function vendorArrivedJob(db: Db, token: string) {
  const ref = await activeJobRef(db, token);
  if (!ref) throw new OrgError('This link no longer works.', 'not_found');
  return run(db, ref.tenant_id, async (tx) => {
    const w = await loadWo(tx, ref.work_order_id, true);
    const by = await vendorOnJob(tx, w.id);
    if (w.status === 'completed' || w.status === 'cancelled') throw new OrgError('This job is closed.', 'conflict');
    await tx.execute(sql`update property.work_orders set vendor_arrived_at = now(), vendor_response = coalesce(vendor_response, 'accepted'), vendor_responded_at = coalesce(vendor_responded_at, now()) where id = ${w.id}`);
    await event(tx, ref.tenant_id, w.id, 'vendor', 'The vendor arrived at the property', by, true);
  });
}

export const jobTokenRef = activeJobRef;
export { event as workOrderEventTx, loadWo as loadWorkOrderTx, tellTenantTx as tellRepairTenantTx };
