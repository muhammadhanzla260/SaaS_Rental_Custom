/**
 * Notices to tenants, owners and approvers. A notice is queued in the same transaction as the event it
 * reports, on the shared message queue, so it goes out exactly once and only if the event happened. The
 * worker's dispatcher sends it through the workspace's own email and SMS settings. Which notices go out,
 * and whether texts go too, are property settings.
 */
import { sql } from 'drizzle-orm';
import { format, money } from '@rental/kernel';
import { enqueueMessage, type Tx } from '@rental/db';
import { PROPERTY_MESSAGE_TYPES, type MessageType } from '@rental/core';
import { lateFeeAmount } from '../domain/late-fee';
import { P, REQUIRED_NOTICES } from '../domain/settings';
import { settingTx } from './config';
import { run, today } from './run';
import { insuranceDueTx } from './vendors';
import type { Db } from '@rental/db';

type PropertyNotice = (typeof PROPERTY_MESSAGE_TYPES)[number];
/** Notices that have a text version. */
const HAS_TEXT = new Set<PropertyNotice>(['prop_rent_due', 'prop_rent_late', 'prop_payment_returned', 'prop_job_assigned', 'prop_repair_update']);

export const appUrl = () => (process.env.APP_URL || process.env.BETTER_AUTH_URL || 'http://localhost:3000').replace(/\/$/, '');
export const usdText = (minor: number | string) => format(money(Number(minor), 'USD'), 'en-US');
export const dateText = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

async function slugOf(tx: Tx) {
  const [t] = await tx.execute<{ slug: string }>(sql`select slug from public.tenants where id = current_setting('app.tenant_id')::uuid`);
  return t?.slug ?? '';
}

async function enabled(tx: Tx, type: PropertyNotice, propertyId?: string | null) {
  if ((REQUIRED_NOTICES as readonly string[]).includes(type)) return true;
  return !(await settingTx(tx, P.noticesOff, propertyId ?? undefined)).includes(type);
}

async function smsReady(tx: Tx) {
  const [a] = await tx.execute<{ ok: boolean }>(sql`select provider <> 'none' and sending_number is not null as ok from public.sms_accounts limit 1`);
  return !!a?.ok;
}

/**
 * Queue a notice to a tenant or owner (a party). `key` makes it once-only: the same key never sends
 * twice. Missing addresses are logged as skipped, so staff can see why someone was not told.
 */
export async function notifyPartyTx(tx: Tx, tenantId: string, n: {
  type: PropertyNotice; partyId: string; key: string; propertyId?: string | null; portal: 'owner' | 'tenant' | null; fields: Record<string, string>;
  /** Stored files to attach to the email (not the text). */
  attachments?: { fileId: string }[];
}) {
  if (!(await enabled(tx, n.type, n.propertyId))) return 0;
  const [c] = await tx.execute<{ name: string; first: string | null; email: string | null; phone: string | null; sms_ok: boolean }>(sql`
    select display_name as name, first_name as first, email::text as email, phone, sms_opt_in as sms_ok from public.customers where id = ${n.partyId}`);
  if (!c) return 0;
  const fields = {
    'customer.name': c.name, 'customer.first_name': c.first || c.name.split(' ')[0] || c.name,
    ...(n.portal ? { portal_link: `${appUrl()}/${n.portal}/${await slugOf(tx)}` } : {}), ...n.fields,
  };
  let queued = 0;
  const email = await enqueueMessage(tx, tenantId, {
    key: `prop:${n.key}`, type: n.type as MessageType, channel: 'email', toAddress: c.email, toName: c.name, meta: { fields, partyId: n.partyId, ...(n.attachments?.length ? { attachments: n.attachments } : {}) },
    skip: c.email ? null : 'No email address for this person',
  });
  if (email) queued++;
  if (HAS_TEXT.has(n.type) && (await settingTx(tx, P.noticeTexts, n.propertyId ?? undefined)) && (await smsReady(tx))) {
    const text = await enqueueMessage(tx, tenantId, {
      key: `prop:${n.key}:sms`, type: n.type as MessageType, channel: 'sms', toAddress: c.phone, toName: c.name, meta: { fields, partyId: n.partyId },
      skip: !c.phone ? 'No mobile number' : !c.sms_ok ? 'Opted out of texts' : null,
    });
    if (text) queued++;
  }
  return queued;
}

/** Queue a notice to everyone who can approve (owners and admins of the workspace), except `skipUser`. */
export async function notifyApproversTx(tx: Tx, tenantId: string, n: { type: 'prop_approval_needed' | 'prop_deadline'; key: string; what: string; path: string; skipUser?: string | null }) {
  if (!(await enabled(tx, n.type))) return 0;
  const people = await tx.execute<{ id: string; name: string; email: string }>(sql`
    select u.id, u.name, u.email::text as email from public.memberships m join public.users u on u.id = m.user_id
    where m.tenant_id = current_setting('app.tenant_id')::uuid and m.status = 'active' and m.role in ('owner', 'admin') order by u.id`);
  let queued = 0;
  for (const p of people) {
    if (p.id === n.skipUser) continue;
    const row = await enqueueMessage(tx, tenantId, {
      key: `prop:${n.key}:${p.id}`, type: n.type, channel: 'email', audience: 'office', toAddress: p.email, toName: p.name,
      meta: { fields: { 'alert.what': n.what, 'alert.link': `${appUrl()}/${await slugOf(tx)}/property${n.path}` } },
    });
    if (row) queued++;
  }
  return queued;
}

/** Queue an office alert to particular team members (the person on call, an assignee). */
/**
 * Of these approver-alert keys, the ones every current approver has already been sent: a daily job
 * skips them in one query instead of trying each again (QA AC-G-04).
 */
export async function alreadyAlertedTx(tx: Tx, keys: string[]): Promise<Set<string>> {
  if (!keys.length) return new Set();
  const people = await tx.execute<{ id: string }>(sql`select m.user_id as id from public.memberships m
    where m.tenant_id = current_setting('app.tenant_id')::uuid and m.status = 'active' and m.role in ('owner', 'admin')`);
  if (!people.length) return new Set(keys);
  const want = keys.flatMap((k) => people.map((p) => `prop:${k}:${p.id}`));
  const have = new Set((await tx.execute<{ k: string }>(sql`select idempotency_key as k from public.messages
    where tenant_id = current_setting('app.tenant_id')::uuid and idempotency_key in (select jsonb_array_elements_text(${JSON.stringify(want)}::text::jsonb))`)).map((r) => r.k));
  return new Set(keys.filter((k) => people.every((p) => have.has(`prop:${k}:${p.id}`))));
}

export async function notifyUsersTx(tx: Tx, tenantId: string, n: { userIds: string[]; type: 'prop_approval_needed' | 'prop_deadline'; key: string; what: string; path: string }) {
  if (!n.userIds.length || !(await enabled(tx, n.type))) return 0;
  const people = await tx.execute<{ id: string; name: string; email: string }>(sql`
    select u.id, u.name, u.email::text as email from public.memberships m join public.users u on u.id = m.user_id
    where m.tenant_id = current_setting('app.tenant_id')::uuid and m.status = 'active' and u.id = any(string_to_array(${n.userIds.join(',')}, ',')) order by u.id`);
  let queued = 0;
  for (const p of people) {
    const row = await enqueueMessage(tx, tenantId, {
      key: `prop:${n.key}:${p.id}`, type: n.type, channel: 'email', audience: 'office', toAddress: p.email, toName: p.name,
      meta: { fields: { 'alert.what': n.what, 'alert.link': `${appUrl()}/${await slugOf(tx)}/property${n.path}` } },
    });
    if (row) queued++;
  }
  return queued;
}

/** What a lease owes right now, as text. */
export async function balanceTextTx(tx: Tx, leaseId: string) {
  const [r] = await tx.execute<{ n: string }>(sql`select (coalesce((select sum(amount_minor) from property.charges where lease_id = ${leaseId}), 0)
    - coalesce((select sum(a.amount_minor) from property.allocations a join property.charges c on c.id = a.charge_id and c.tenant_id = a.tenant_id
                where c.lease_id = ${leaseId} and a.reversed_at is null), 0))::text as n`);
  return usdText(Math.max(0, Number(r!.n)));
}

/**
 * The daily reminders: rent due soon, rent past its grace days, deposit refunds coming due, leases
 * ending with no renewal offer. Each is keyed by what it is about, so running hourly sends each once.
 */
export function queueScheduledNotices(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => {
    const day = await today(tx);
    let queued = 0;
    const open = await tx.execute<{ id: string; lease_id: string; property_id: string; property: string; tenant_party_id: string; number: string; amount: string; due_on: string; open: string; days: number }>(sql`
      select c.id, c.lease_id, l.property_id, p.name as property, l.tenant_party_id, l.number, c.amount_minor::text as amount, c.due_on::text,
        (c.amount_minor - coalesce((select sum(a.amount_minor) from property.allocations a where a.charge_id = c.id and a.reversed_at is null), 0))::text as open,
        (c.due_on - current_date) as days
      from property.charges c
      join property.leases l on l.id = c.lease_id and l.tenant_id = c.tenant_id and l.status = 'active'
      join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
      where c.code = 'rent' and c.due_on between current_date - 60 and current_date + 15`);
    for (const c of open) {
      if (Number(c.open) <= 0) continue;
      const fields = { 'property.name': c.property, 'lease.number': c.number, 'rent.amount': usdText(c.amount), 'rent.due_date': dateText(c.due_on), 'balance.due': await balanceTextTx(tx, c.lease_id) };
      const before = await settingTx(tx, P.rentReminderDays, c.property_id);
      if (before > 0 && c.days >= 0 && c.days <= before) {
        queued += await notifyPartyTx(tx, tenantId, { type: 'prop_rent_due', partyId: c.tenant_party_id, key: `rent_due:${c.id}`, propertyId: c.property_id, portal: 'tenant', fields });
      }
      if (-c.days > (await settingTx(tx, P.lateFeeGraceDays, c.property_id))) {
        const fee = lateFeeAmount(Number(c.amount), await settingTx(tx, P.lateFeeMinor, c.property_id), await settingTx(tx, P.lateFeeMaxBp, c.property_id));
        const wording = fee ? (await settingTx(tx, P.lateFeeNoticeText, c.property_id)).replaceAll('{late_fee}', usdText(fee)).replaceAll('{grace_days}', String(await settingTx(tx, P.lateFeeGraceDays, c.property_id))) : '';
        queued += await notifyPartyTx(tx, tenantId, { type: 'prop_rent_late', partyId: c.tenant_party_id, key: `rent_late:${c.id}`, propertyId: c.property_id, portal: 'tenant', fields: { ...fields, 'late_fee.text': wording } });
      }
    }
    const alertDays = await settingTx(tx, P.deadlineAlertDays);
    const refunds = await tx.execute<{ id: string; due_on: string; tenant: string }>(sql`
      select d.id, d.due_on::text, c.display_name as tenant from property.deposit_dispositions d
      join property.leases l on l.id = d.lease_id and l.tenant_id = d.tenant_id
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
      where d.sent_at is null and d.due_on <= current_date + ${alertDays}::int`);
    for (const r of refunds) {
      const late = r.due_on < day;
      queued += await notifyApproversTx(tx, tenantId, {
        type: 'prop_deadline', key: `refund_due:${r.id}:${late ? 'late' : 'soon'}`, path: '/move-out',
        what: late ? `The deposit refund for ${r.tenant} is past its deadline (${dateText(r.due_on)})` : `The deposit refund for ${r.tenant} is due by ${dateText(r.due_on)}`,
      });
    }
    const ending = await tx.execute<{ id: string; property_id: string; tenant: string; ends: string }>(sql`
      select l.id, l.property_id, c.display_name as tenant, l.term_ends_on::text as ends from property.leases l
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
      where l.status = 'active' and l.term_ends_on between current_date and current_date + 180
        and not exists (select 1 from property.lease_terms t where t.lease_id = l.id and t.status = 'offered')`);
    for (const l of ending) {
      const notice = await settingTx(tx, P.renewalNoticeDays, l.property_id);
      const [left] = await tx.execute<{ n: number }>(sql`select (${l.ends}::date - current_date) as n`);
      if (left!.n > notice) continue;
      queued += await notifyApproversTx(tx, tenantId, {
        type: 'prop_deadline', key: `renewal:${l.id}:${l.ends}`, path: '/leases',
        what: `The lease for ${l.tenant} ends ${dateText(l.ends)} and has no renewal offer`,
      });
    }
    for (const v of await insuranceDueTx(tx)) {
      queued += await notifyApproversTx(tx, tenantId, {
        type: 'prop_deadline', key: `insurance:${v.party_id}:${v.expires}:${v.expired ? 'late' : 'soon'}`, path: '/vendors',
        what: v.expired ? `The insurance for ${v.name} expired on ${dateText(v.expires)}` : `The insurance for ${v.name} expires on ${dateText(v.expires)}`,
      });
    }
    return queued;
  });
}

export type NoticeRow = { id: string; type: string; channel: string; to: string | null; name: string | null; status: string; error: string | null; at: string; subject: string | null };

/** The latest property notices, newest first, for the notices log. */
export function listNotices(db: Db, tenantId: string, limit = 200) {
  return run(db, tenantId, async (tx) => Array.from(await tx.execute<NoticeRow>(sql`
    select id, type, channel, to_address as "to", to_name as name, status, last_error as error, coalesce(sent_at, created_at)::text as at, subject
    from public.messages where type like 'prop\_%' order by created_at desc limit ${Math.min(500, Math.max(1, limit))}`)));
}
