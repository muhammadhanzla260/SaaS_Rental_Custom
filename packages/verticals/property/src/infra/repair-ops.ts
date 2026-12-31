/**
 * Running repairs as a service (M&G plan page 5): who is on call, the acknowledgement target (an
 * emergency within the set minutes, a routine request within one working day), escalation when nobody
 * picks a job up, an owner who does not answer, or a vendor who does not accept; a backup vendor; and
 * the tenant's confirmation that the repair is fixed (a "not fixed" reopens the job).
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { addWorkingDays, isWorkingDay } from '../domain/working-days';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { notifyApproversTx, notifyUsersTx } from './notices';
import { run } from './run';
import { vendorBlockTx } from './vendors';

const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute(q)) as T[];
const member = (actor: Actor) => {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
};
async function eventTx(tx: Tx, tenantId: string, workOrderId: string, kind: 'status' | 'note' | 'vendor', body: string, by: string, visibleToTenant = false) {
  await tx.execute(sql`insert into property.work_order_events (tenant_id, work_order_id, kind, body, by_who, visible_to_tenant, created_at)
    values (${tenantId}, ${workOrderId}, ${kind}, ${body.slice(0, 4000)}, ${by}, ${visibleToTenant}, clock_timestamp())`);
}

// ---------------------------------------------------------------- on call

const shiftSchema = z.object({
  userId: z.string().min(1).max(100),
  startsOn: z.iso.date('Enter the first day.'),
  endsOn: z.iso.date('Enter the last day.'),
  phone: z.string().trim().max(40).refine((p) => !p || p.replace(/\D/g, '').length >= 7, 'Enter a phone number with at least 7 digits.').optional(),
  note: z.string().trim().max(300).optional(),
}).refine((s) => s.endsOn >= s.startsOn, { message: 'The last day is before the first day.', path: ['endsOn'] });

export function addOnCallShift(db: Db, tenantId: string, actor: Actor, input: z.input<typeof shiftSchema>) {
  const s = shiftSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const [m] = await rows<{ id: string }>(tx, sql`select user_id as id from public.memberships where tenant_id = ${tenantId} and user_id = ${s.userId} and status = 'active'`);
    if (!m) throw new OrgError('Pick a member of your team.', 'invalid');
    // QA AM-G-10: one person, one shift at a time.
    const [clash] = await rows<{ s: string; e: string }>(tx, sql`select starts_on::text as s, ends_on::text as e from property.on_call_shifts
      where user_id = ${s.userId} and starts_on <= ${s.endsOn}::date and ends_on >= ${s.startsOn}::date limit 1`);
    if (clash) throw new OrgError(`They already have a shift from ${clash.s} to ${clash.e}.`, 'conflict');
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.on_call_shifts (tenant_id, user_id, starts_on, ends_on, phone, note, created_by)
      values (${tenantId}, ${s.userId}, ${s.startsOn}, ${s.endsOn}, ${s.phone || null}, ${s.note || null}, ${by}) returning id`);
    await audit(tx, tenantId, actor, { type: 'on_call', id: r!.id }, 'on_call.added', { userId: s.userId, startsOn: s.startsOn, endsOn: s.endsOn });
    return r!.id;
  });
}

export function removeOnCallShift(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const r = await tx.execute(sql`delete from property.on_call_shifts where id = ${z.uuid().parse(id)} and ends_on >= current_date returning id`);
    if (!r.length) throw new OrgError('Only a current or future shift can be removed.', 'invalid');
    await audit(tx, tenantId, actor, { type: 'on_call', id }, 'on_call.removed');
  });
}

export type OnCallShift = { id: string; userId: string; name: string; startsOn: string; endsOn: string; phone: string | null; note: string | null; now: boolean };

export function listOnCall(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<OnCallShift>(tx, sql`select s.id, s.user_id as "userId", coalesce(u.name, s.user_id) as name, s.starts_on::text as "startsOn", s.ends_on::text as "endsOn",
    s.phone, s.note, (current_date between s.starts_on and s.ends_on) as now from property.on_call_shifts s left join public.users u on u.id = s.user_id
    where s.ends_on >= current_date - 30 order by s.starts_on limit 100`));
}

/** Who is on call today (the shift that started last wins when shifts overlap). */
export async function onCallTx(tx: Tx): Promise<{ userId: string; name: string; phone: string | null } | null> {
  const [s] = await rows<{ userId: string; name: string; phone: string | null }>(tx, sql`select s.user_id as "userId", coalesce(u.name, s.user_id) as name, s.phone
    from property.on_call_shifts s left join public.users u on u.id = s.user_id where current_date between s.starts_on and s.ends_on order by s.starts_on desc, s.created_at desc limit 1`);
  return s ?? null;
}

// ---------------------------------------------------------------- service targets

/** The workspace clock: today's date, the hour and whether the office is open now. */
async function clockTx(tx: Tx) {
  const [c] = await rows<{ day: string; hour: number }>(tx, sql`select current_date::text as day, extract(hour from localtime)::int as hour`);
  const hours = await settingTx(tx, P.businessHours);
  const open = isWorkingDay(c!.day) && c!.hour >= hours.start && c!.hour < hours.end;
  return { day: c!.day, hour: c!.hour, open, hours };
}

/**
 * Set a new job's acknowledgement target and alert whoever must act: an emergency is due within the set
 * minutes and goes to the person on call (and the approvers) at once; anything else is due by closing
 * time after the set number of working days. A job entered by a team member is acknowledged already.
 */
export async function serviceTargetsTx(tx: Tx, tenantId: string, id: string, w: { number: string; title: string; priority: string; acknowledgedBy: string | null }) {
  const clock = await clockTx(tx);
  const emergency = w.priority === 'emergency';
  const afterHours = !clock.open;
  let due: string;
  if (emergency) {
    due = (await rows<{ d: string }>(tx, sql`select (now() + make_interval(mins => ${await settingTx(tx, P.emergencyAckMinutes)}::int))::text as d`))[0]!.d;
  } else {
    // Counting starts from the next working morning when it comes in after hours.
    // Due the same time of day N working days later (QA JG-G-12); after hours, the clock starts at the next opening.
    const n = Math.max(1, await settingTx(tx, P.routineAckBusinessDays));
    if (clock.open) {
      const dueDay = addWorkingDays(clock.day, n);
      due = (await rows<{ d: string }>(tx, sql`select ((${dueDay}::date + localtime)::timestamp at time zone current_setting('TimeZone'))::text as d`))[0]!.d;
    } else {
      const start = isWorkingDay(clock.day) && clock.hour < clock.hours.start ? clock.day : addWorkingDays(clock.day, 1);
      const dueDay = addWorkingDays(start, n);
      due = (await rows<{ d: string }>(tx, sql`select ((${dueDay}::date + make_interval(hours => ${clock.hours.start}::int))::timestamp at time zone current_setting('TimeZone'))::text as d`))[0]!.d;
    }
  }
  await tx.execute(sql`update property.work_orders set after_hours = ${afterHours}, ack_due_at = ${due}::timestamptz,
    acknowledged_at = case when ${w.acknowledgedBy}::text is not null then now() end, acknowledged_by = ${w.acknowledgedBy} where id = ${id}`);
  if (emergency) {
    const oncall = await onCallTx(tx);
    if (oncall) await notifyUsersTx(tx, tenantId, { userIds: [oncall.userId], type: 'prop_approval_needed', key: `oncall:${id}`, path: `/maintenance/${id}`, what: `${afterHours ? 'After-hours e' : 'E'}mergency repair ${w.number}: ${w.title}. You are on call` });
    if (afterHours) await eventTx(tx, tenantId, id, 'status', oncall ? `After hours: sent to ${oncall.name} (on call)${oncall.phone ? `, ${oncall.phone}` : ''}` : 'After hours: nobody is on call, so the approvers were alerted', 'system');
  }
}

export function acknowledgeWorkOrder(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const r = await tx.execute(sql`update property.work_orders set acknowledged_at = now(), acknowledged_by = ${by}, updated_at = now() where id = ${z.uuid().parse(id)} and acknowledged_at is null returning id`);
    if (!r.length) throw new OrgError('This job is already acknowledged.', 'conflict');
    await eventTx(tx, tenantId, id, 'status', 'Acknowledged', by, true);
    await audit(tx, tenantId, actor, { type: 'work_order', id }, 'work_order.acknowledged');
  });
}

/** When an owner is asked to approve, they have the set hours to answer (a quarter of that for an emergency). */
export async function ownerReplyDueTx(tx: Tx, workOrderId: string, propertyId: string, emergency: boolean) {
  const hours = await settingTx(tx, P.ownerReplyHours, propertyId);
  const mins = Math.max(30, Math.round((hours * 60) / (emergency ? 4 : 1)));
  await tx.execute(sql`update property.work_orders set owner_reply_due_at = now() + make_interval(mins => ${mins}::int), owner_escalated_at = null where id = ${workOrderId}`);
}

/**
 * Hourly from the worker: jobs nobody acknowledged in time, owners who did not answer, vendors who did
 * not accept. Each alert goes once per job and cause. Each job is handled in its own short transaction,
 * re-checked under a row lock it skips if someone is working on the job (QA AC-G-05), so a backlog
 * clears in one run and an acknowledgement is never held up.
 */
export async function escalateRepairs(db: Db, tenantId: string) {
  const ACK = sql`w.acknowledged_at is null and w.escalated_at is null and w.ack_due_at < now() and w.status not in ('completed','cancelled')`;
  const OWNER = sql`w.owner_reply_due_at < now() and w.owner_escalated_at is null and w.status not in ('completed','cancelled')
    and exists (select 1 from property.spend_approvals a where a.subject_type = 'work_order' and a.subject_id = w.id and a.level = 'owner' and a.status = 'pending')`;
  const vendorLate = (hours: number) => sql`w.status = 'assigned' and w.vendor_response is null and w.vendor_arrived_at is null and w.vendor_escalated_at is null
    and (select max(e.created_at) from property.work_order_events e where e.work_order_id = w.id and e.kind = 'assigned')
        < now() - make_interval(mins => (case when w.priority = 'emergency' then ${hours * 15} else ${hours * 60} end)::int)`;
  const plan = await run(db, tenantId, async (tx) => {
    const hours = await settingTx(tx, P.vendorReplyHours);
    const ids = async (cond: ReturnType<typeof sql>) => (await rows<{ id: string }>(tx, sql`select w.id from property.work_orders w where ${cond} limit 1000`)).map((r) => r.id);
    return { hours, ack: await ids(ACK), owner: await ids(OWNER), vendor: await ids(vendorLate(hours)) };
  });
  const one = (id: string, cond: ReturnType<typeof sql>, fn: (tx: Tx, w: { id: string; number: string; title: string; priority: string; backup: boolean }) => Promise<number>) =>
    run(db, tenantId, async (tx) => {
      const [w] = await rows<{ id: string; number: string; title: string; priority: string; backup: boolean }>(tx, sql`select w.id, w.number, w.title, w.priority,
        w.backup_vendor_party_id is not null as backup from property.work_orders w where w.id = ${id} and ${cond} for update skip locked`);
      return w ? fn(tx, w) : 0;
    });
  let alerts = 0;
  for (const id of plan.ack) {
    alerts += await one(id, ACK, async (tx, w) => {
      const oncall = await onCallTx(tx);
      const what = `${w.priority === 'emergency' ? 'Emergency' : 'Repair'} ${w.number} (${w.title}) was not acknowledged in time`;
      // The person on call gets one alert even when they are also an approver (QA JG-G-13).
      let n = await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `ack-late:${w.id}`, path: `/maintenance/${w.id}`, what, skipUser: oncall?.userId ?? null });
      if (oncall) n += await notifyUsersTx(tx, tenantId, { userIds: [oncall.userId], type: 'prop_deadline', key: `ack-late-oncall:${w.id}`, path: `/maintenance/${w.id}`, what });
      await tx.execute(sql`update property.work_orders set escalated_at = now() where id = ${w.id}`);
      await eventTx(tx, tenantId, w.id, 'status', 'Not acknowledged in time: the approvers and the person on call were alerted', 'system');
      return n;
    });
  }
  for (const id of plan.owner) {
    alerts += await one(id, OWNER, async (tx, w) => {
      const skip = w.priority === 'emergency' ? ' If it cannot wait, the emergency rule in Property settings lets you go ahead and tell the owner.' : '';
      const n = await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `owner-late:${w.id}`, path: `/maintenance/${w.id}`, what: `The owner has not answered the spending request for ${w.number} (${w.title}). Call them and record their answer.${skip}` });
      await tx.execute(sql`update property.work_orders set owner_escalated_at = now() where id = ${w.id}`);
      await eventTx(tx, tenantId, w.id, 'status', 'The owner did not answer in time: the office was asked to call', 'system');
      return n;
    });
  }
  for (const id of plan.vendor) {
    alerts += await one(id, vendorLate(plan.hours), async (tx, w) => {
      // Once per send: a new send to a vendor clears vendor_escalated_at (QA JG-G-13).
      const n = await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `vendor-late:${w.id}:${Date.now()}`, path: `/maintenance/${w.id}`,
        what: `The vendor has not accepted ${w.number} (${w.title}).${w.backup ? ' Send it to the backup vendor.' : ' Call them or send it to another vendor.'}` });
      await tx.execute(sql`update property.work_orders set vendor_escalated_at = now() where id = ${w.id}`);
      return n;
    });
  }
  return alerts;
}

// ---------------------------------------------------------------- backup vendor

export function setBackupVendor(db: Db, tenantId: string, actor: Actor, id: string, vendorPartyId: string | null) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const [w] = await rows<{ vendor: string | null; status: string }>(tx, sql`select vendor_party_id as vendor, status from property.work_orders where id = ${z.uuid().parse(id)} for update`);
    if (!w) throw new OrgError('Job not found.', 'not_found');
    if (w.status === 'completed' || w.status === 'cancelled') throw new OrgError('This job is closed.', 'conflict');
    if (vendorPartyId) {
      if (vendorPartyId === w.vendor) throw new OrgError('The backup must be a different vendor.', 'invalid');
      const block = await vendorBlockTx(tx, z.uuid().parse(vendorPartyId), 'job');
      if (block) throw new OrgError(block, 'invalid');
    }
    await tx.execute(sql`update property.work_orders set backup_vendor_party_id = ${vendorPartyId} where id = ${id}`);
    const [v] = vendorPartyId ? await rows<{ name: string }>(tx, sql`select display_name as name from public.customers where id = ${vendorPartyId}`) : [];
    await eventTx(tx, tenantId, id, 'note', v ? `Backup vendor: ${v.name}` : 'Backup vendor removed', by);
  });
}

// ---------------------------------------------------------------- tenant confirmation

async function confirmTx(tx: Tx, tenantId: string, id: string, fixed: boolean, feedback: string | null, by: string) {
  const [w] = await rows<{ status: string; number: string; title: string; vendor: string | null; confirmed: string | null }>(tx, sql`
    select status, number, title, vendor_party_id as vendor, tenant_confirmation as confirmed from property.work_orders where id = ${id} for update`);
  if (!w) throw new OrgError('Not found.', 'not_found');
  if (w.status !== 'completed') throw new OrgError('Only a finished repair can be confirmed.', 'conflict');
  if (w.confirmed) throw new OrgError('This repair was already confirmed.', 'conflict');
  if (fixed) {
    await tx.execute(sql`update property.work_orders set tenant_confirmation = 'fixed', tenant_confirmed_at = now(), tenant_feedback = ${feedback} where id = ${id}`);
    await eventTx(tx, tenantId, id, 'status', `Tenant confirmed it is fixed${feedback ? `: ${feedback}` : ''}`, by, true);
    return;
  }
  if (!feedback || feedback.length < 3) throw new OrgError('Say what is still wrong.', 'invalid');
  // Not fixed: the job opens again with the same vendor, and the office is told.
  await tx.execute(sql`update property.work_orders set tenant_confirmation = 'not_fixed', tenant_confirmed_at = now(), tenant_feedback = ${feedback},
    status = ${w.vendor ? 'assigned' : 'open'}, completed_at = null, reopened_count = reopened_count + 1, acknowledged_at = null, acknowledged_by = null, escalated_at = null,
    vendor_arrived_at = null, work_done_at = null, work_done_note = null, vendor_escalated_at = null,
    ack_due_at = now() + interval '1 day' where id = ${id}`);
  await eventTx(tx, tenantId, id, 'status', `Tenant says it is not fixed: ${feedback}. The job is open again`, by, true);
  await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `not-fixed:${id}:${Date.now()}`, path: `/maintenance/${id}`, what: `The tenant says ${w.number} (${w.title}) is not fixed: ${feedback}` });
}

const confirmSchema = z.object({ fixed: z.boolean(), feedback: z.string().trim().max(1000).optional() });

/** The tenant answers "Is it fixed?" in their portal. Only the tenant on the job's lease (or who reported it). */
export function tenantConfirmRepair(db: Db, tenantId: string, partyId: string, id: string, input: z.input<typeof confirmSchema>) {
  const c = confirmSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const [ok] = await rows<{ id: string }>(tx, sql`select w.id from property.work_orders w left join property.leases l on l.id = w.lease_id and l.tenant_id = w.tenant_id
      where w.id = ${z.uuid().parse(id)} and (w.reported_by_party = ${partyId} or l.tenant_party_id = ${partyId})`);
    if (!ok) throw new OrgError('Not found.', 'not_found');
    await confirmTx(tx, tenantId, id, c.fixed, c.feedback || null, `tenant:${partyId}`);
  });
}

/** Staff record the tenant's answer given by phone or in person. */
export function recordTenantConfirmation(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof confirmSchema>) {
  const c = confirmSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await confirmTx(tx, tenantId, z.uuid().parse(id), c.fixed, c.feedback ? `${c.feedback} (recorded by staff)` : c.fixed ? 'recorded by staff' : null, by);
  });
}

export type RepairOps = {
  id: string; afterHours: boolean; ackDueAt: string | null; acknowledgedAt: string | null; acknowledgedBy: string | null; escalatedAt: string | null; ackLate: boolean; ackWasLate: boolean;
  backupVendorPartyId: string | null; backupVendor: string | null; vendorArrivedAt: string | null; workDoneAt: string | null; workDoneNote: string | null;
  tenantConfirmation: string | null; tenantConfirmedAt: string | null; tenantFeedback: string | null; ownerReplyDueAt: string | null; reopenedCount: number;
};

export function repairOps(db: Db, tenantId: string, id: string) {
  return run(db, tenantId, async (tx) => (await rows<RepairOps>(tx, sql`select w.id, w.after_hours as "afterHours", to_char(w.ack_due_at, 'YYYY-MM-DD HH24:MI') as "ackDueAt",
    to_char(w.acknowledged_at, 'YYYY-MM-DD HH24:MI') as "acknowledgedAt", coalesce(u.name, w.acknowledged_by) as "acknowledgedBy", to_char(w.escalated_at, 'YYYY-MM-DD HH24:MI') as "escalatedAt",
    (w.acknowledged_at is null and w.ack_due_at < now() and w.status not in ('completed','cancelled')) as "ackLate",
    (w.acknowledged_at is not null and w.acknowledged_at > w.ack_due_at) as "ackWasLate",
    w.backup_vendor_party_id as "backupVendorPartyId", b.display_name as "backupVendor", to_char(w.vendor_arrived_at, 'YYYY-MM-DD HH24:MI') as "vendorArrivedAt",
    to_char(w.work_done_at, 'YYYY-MM-DD HH24:MI') as "workDoneAt", w.work_done_note as "workDoneNote", w.tenant_confirmation as "tenantConfirmation",
    to_char(w.tenant_confirmed_at, 'YYYY-MM-DD HH24:MI') as "tenantConfirmedAt", w.tenant_feedback as "tenantFeedback", to_char(w.owner_reply_due_at, 'YYYY-MM-DD HH24:MI') as "ownerReplyDueAt",
    w.reopened_count as "reopenedCount"
    from property.work_orders w left join public.users u on u.id = w.acknowledged_by left join public.customers b on b.id = w.backup_vendor_party_id where w.id = ${z.uuid().parse(id)}`))[0] ?? null);
}

/** For the maintenance list: jobs waiting to be acknowledged, late first, and finished jobs awaiting the tenant's answer. */
export function repairQueue(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => ({
    unacknowledged: await rows<{ id: string; number: string; title: string; priority: string; property: string; due: string; late: boolean; afterHours: boolean }>(tx, sql`
      select w.id, w.number, w.title, w.priority, p.name as property, to_char(w.ack_due_at, 'YYYY-MM-DD HH24:MI') as due, w.ack_due_at < now() as late, w.after_hours as "afterHours"
      from property.work_orders w join property.properties p on p.id = w.property_id and p.tenant_id = w.tenant_id
      where w.acknowledged_at is null and w.status not in ('completed','cancelled') order by w.ack_due_at nulls last limit 100`),
    awaitingTenant: await rows<{ id: string; number: string; title: string; property: string; completed: string }>(tx, sql`
      select w.id, w.number, w.title, p.name as property, w.completed_at::date::text as completed
      from property.work_orders w join property.properties p on p.id = w.property_id and p.tenant_id = w.tenant_id
      where w.status = 'completed' and w.tenant_confirmation is null and w.lease_id is not null and w.completed_at > now() - interval '30 days' order by w.completed_at desc limit 100`),
    oncall: await onCallTx(tx),
  }));
}

/** For the tenant portal: finished repairs waiting for their answer. */
export function tenantRepairsToConfirm(db: Db, tenantId: string, partyId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; number: string; title: string; completed: string; note: string | null }>(tx, sql`
    select w.id, w.number, w.title, w.completed_at::date::text as completed, w.work_done_note as note from property.work_orders w
    left join property.leases l on l.id = w.lease_id and l.tenant_id = w.tenant_id
    where w.status = 'completed' and w.tenant_confirmation is null and (w.reported_by_party = ${partyId} or l.tenant_party_id = ${partyId})
      and w.completed_at > now() - interval '30 days' order by w.completed_at desc`));
}

/** The number a tenant should call for an emergency: the person on call, else the business phone. */
export function emergencyPhone(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => {
    const on = await onCallTx(tx);
    if (on?.phone) return on.phone;
    const [b] = await rows<{ phone: string | null }>(tx, sql`select phone from public.tenants where id = ${tenantId}`);
    return b?.phone ?? null;
  });
}
