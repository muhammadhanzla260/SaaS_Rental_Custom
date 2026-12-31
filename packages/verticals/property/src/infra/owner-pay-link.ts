/**
 * The owner's payment link: opened from the email or right after signing, no login needed. The link is
 * the permission, for one request only. Also the reminders until it is paid, and giving the repair
 * reserve back when the home was not rented.
 */
import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { audit, OrgError, type Actor } from '@rental/platform';
import { decryptSecret, encryptSecret } from '@rental/platform-db';
import type { Db, Tx } from '../db';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { lockMoneyOut } from './locks';
import { appUrl, notifyPartyTx, usdText } from './notices';
import { onlineBlockTx, processorTx } from './online';
import { ownerStartPayment, ownerStripeCheckout, ownerSubmitTestCheckout, syncOwnerPayment } from './owner-payments';
import { run, today } from './run';
import { openLinkOnly } from './link-open';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const sealContext = (tenantId: string, id: string) => `property-owner-pay:${tenantId}:${id}`;
const linkOf = (token: string) => `${appUrl()}/pay/${token}`;

/** The link for one request. Made once; a request from before links existed gets one now. */
export async function payLinkTx(tx: Tx, tenantId: string, id: string): Promise<string> {
  const [c] = await tx.execute<{ sealed: string | null }>(sql`select pay_token_sealed as sealed from property.owner_contributions where id = ${id} for update`);
  if (!c) throw new OrgError('Request not found.', 'not_found');
  if (c.sealed) {
    try { return linkOf(decryptSecret(c.sealed, undefined, sealContext(tenantId, id))); } catch { /* The key changed: make a new one. */ }
  }
  const token = randomBytes(24).toString('base64url');
  await tx.execute(sql`update property.owner_contributions set pay_token_hash = ${sha(token)}, pay_token_sealed = ${encryptSecret(token, undefined, sealContext(tenantId, id))} where id = ${id}`);
  return linkOf(token);
}

/** The refund promise shown wherever the repair reserve is asked for. Empty for other money. */
export const refundTextTx = async (tx: Tx, isReserve: boolean, propertyId?: string) => (isReserve ? await settingTx(tx, P.reserveRefundNote, propertyId) : '');

/** Emails the owner the request with its link. `key` makes it once-only. */
export async function sendPayRequestTx(tx: Tx, tenantId: string, id: string, key: string, note = '') {
  const [c] = await tx.execute<{ owner: string; property_id: string; property: string; amount: string; reason: string; reserve: boolean }>(sql`
    select o.owner_party_id as owner, o.property_id, p.name as property, o.amount_minor::text as amount, o.reason, o.is_reserve as reserve
    from property.owner_contributions o join property.properties p on p.id = o.property_id and p.tenant_id = o.tenant_id where o.id = ${id}`);
  return notifyPartyTx(tx, tenantId, {
    type: 'prop_owner_contribution', partyId: c!.owner, key, propertyId: c!.property_id, portal: 'owner',
    fields: { 'contribution.amount': usdText(c!.amount), 'property.name': c!.property, reason: `${c!.reason}${note}`, 'refund.text': await refundTextTx(tx, c!.reserve, c!.property_id), pay_link: await payLinkTx(tx, tenantId, id) },
  });
}

// ---------------------------------------------------------------- the page behind the link

async function byToken(db: Db, token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const [r] = await db.execute<{ tenant_id: string; contribution_id: string }>(sql`select * from property.owner_request_for_token(${sha(token)})`);
  if (!r || !(await openLinkOnly(db, r))) return null;
  const party = await run(db, r.tenant_id, async (tx) => (await tx.execute<{ party: string }>(sql`select owner_party_id as party from property.owner_contributions where id = ${r.contribution_id}`))[0]!.party);
  return { tenantId: r.tenant_id, id: r.contribution_id, party };
}
async function need(db: Db, token: string) {
  const ref = await byToken(db, token);
  if (!ref) throw new OrgError('This link is not valid.', 'not_found');
  return ref;
}

export async function ownerPayView(db: Db, token: string) {
  const ref = await byToken(db, token);
  if (!ref) return null;
  return run(db, ref.tenantId, async (tx) => {
    const [c] = await tx.execute<{ property: string; property_id: string; amount: string; reason: string; status: 'requested' | 'received' | 'cancelled'; cleared: boolean; reserve: boolean; owner: string; business: string; phone: string | null; email: string | null; last: string | null }>(sql`
      select p.name as property, o.property_id, o.amount_minor::text as amount, o.reason, o.status, o.cleared, o.is_reserve as reserve, c.display_name as owner, t.name as business, t.phone, t.email::text as email,
        (select x.status from property.owner_payments x where x.contribution_id = o.id order by x.created_at desc limit 1) as last
      from property.owner_contributions o join property.properties p on p.id = o.property_id and p.tenant_id = o.tenant_id
      join public.customers c on c.id = o.owner_party_id and c.tenant_id = o.tenant_id join public.tenants t on t.id = o.tenant_id where o.id = ${ref.id}`);
    const blocked = await onlineBlockTx(tx, ref.tenantId, { property_id: c!.property_id, certified_funds_only: false });
    const provider = blocked ? null : (await processorTx(tx, ref.tenantId))!.provider;
    return { ...c!, amount: Number(c!.amount), refund: await refundTextTx(tx, c!.reserve, c!.property_id), provider, payInstructions: (await settingTx(tx, P.payInstructions)).trim() };
  });
}

/** Test processor: the owner authorizes the debit. */
export async function payLinkTestPay(db: Db, token: string, input: { accountLast4: string; agree: boolean }) {
  const { tenantId, id, party } = await need(db, token);
  return ownerSubmitTestCheckout(db, tenantId, party, await ownerStartPayment(db, tenantId, party, id), input);
}

/** Stripe: the secret its own payment form needs. */
export async function payLinkStripe(db: Db, token: string) {
  const { tenantId, id, party } = await need(db, token);
  return ownerStripeCheckout(db, tenantId, party, await ownerStartPayment(db, tenantId, party, id));
}

/** Ask Stripe what happened to the latest payment, so the page is right before the webhook arrives. */
export async function payLinkSync(db: Db, token: string, force = false) {
  const { tenantId, id, party } = await need(db, token);
  const last = await run(db, tenantId, async (tx) => (await tx.execute<{ id: string }>(sql`select id from property.owner_payments
    where contribution_id = ${id} and provider = 'stripe' and status in ('started', 'pending', 'failed') order by created_at desc limit 1`))[0]);
  if (last) await syncOwnerPayment(db, tenantId, party, last.id, force);
}

/** The links for what this owner still has to pay, for their portal. */
export function ownerPayLinks(db: Db, tenantId: string, partyId: string): Promise<Record<string, string>> {
  return run(db, tenantId, async (tx) => {
    const open = Array.from(await tx.execute<{ id: string }>(sql`select id from property.owner_contributions where owner_party_id = ${partyId} and status = 'requested'`));
    const out: Record<string, string> = {};
    for (const c of open) out[c.id] = await payLinkTx(tx, tenantId, c.id);
    return out;
  });
}

/**
 * Not paid yet: a reminder after 3 days and another after 10 (worker; each goes once). Only requests whose
 * reminder for this stage has not gone yet, oldest first, 50 to a transaction (QA AC-02: one transaction over
 * 1,000 requests held their rows for 18 s and sent the same 1,000 every run, so most owners were never reminded).
 */
export async function remindOwnerPayments(db: Db, tenantId: string) {
  const BATCH = 50;
  const seen: string[] = []; // asked once per run, even when nothing could be sent (an owner with no email)
  let n = 0;
  for (let round = 0; round < 20; round++) {
    const ids = await run(db, tenantId, async (tx) => {
      const open = Array.from(await tx.execute<{ id: string; stage: number }>(sql`
        select o.id, case when o.requested_at < now() - interval '10 days' then 2 else 1 end as stage
        from property.owner_contributions o
        where o.status = 'requested' and o.requested_at < now() - interval '3 days'
          and not exists (select 1 from public.messages m where m.tenant_id = o.tenant_id
            and m.idempotency_key = 'prop:contribution:' || o.id || ':remind:' || case when o.requested_at < now() - interval '10 days' then 2 else 1 end)
          and not (o.id::text in (select jsonb_array_elements_text(${JSON.stringify(seen)}::jsonb)))
        order by o.requested_at limit ${BATCH}`));
      for (const c of open) n += await sendPayRequestTx(tx, tenantId, c.id, `contribution:${c.id}:remind:${c.stage}`, ' (reminder: we have not received it yet)');
      return open.map((c) => c.id);
    });
    seen.push(...ids);
    if (ids.length < BATCH) break;
  }
  return n;
}

// ---------------------------------------------------------------- giving the reserve back

/**
 * The home was not rented: stop holding the reserve back, so what is left of it (after repairs paid from it) goes to the owner in the next
 * owner payout. Money still leaves only when a second person approves that payout.
 */
export function returnOwnerReserve(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    await lockMoneyOut(tx);
    const [c] = await tx.execute<{ property_id: string; property: string; reserve: boolean; status: string; cleared: boolean; returning: boolean; rented: boolean; held: string; received: string; unpaid: boolean }>(sql`
      select o.property_id, p.name as property, o.is_reserve as reserve, o.status, o.cleared, o.return_requested_at is not null as returning,
        exists (select 1 from property.leases l where l.property_id = o.property_id and l.status in ('active', 'ended')) as rented,
        o.received_minor::text as received,
        exists (select 1 from property.vendor_bills b where b.property_id = o.property_id and b.status in ('submitted', 'open', 'in_batch'))
          or exists (select 1 from property.work_orders w where w.property_id = o.property_id and w.status in ('assigned', 'scheduled')) as unpaid,
        coalesce((select sum(j.credit_minor - j.debit_minor) from platform.journal_lines j join platform.ledger_accounts a on a.tenant_id = j.tenant_id and a.id = j.account_id and a.code = '2000'
          where j.subject_type = 'property' and j.subject_id = o.property_id and j.party_id = o.owner_party_id), 0)::text as held
      from property.owner_contributions o join property.properties p on p.id = o.property_id and p.tenant_id = o.tenant_id where o.id = ${id} for update of o`);
    if (!c?.reserve) throw new OrgError('This is not a repair reserve.', 'invalid');
    if (c.returning) throw new OrgError('This reserve is already on its way back to the owner.', 'conflict');
    if (c.status !== 'received' || !c.cleared) throw new OrgError('The bank has not confirmed this money yet. Return it once it clears.', 'conflict');
    if (c.rented) throw new OrgError('This home has been rented, so the reserve stays for its repairs.', 'invalid');
    // What was spent stays spent: the repair is paid first, then the rest goes back.
    if (c.unpaid) throw new OrgError('This home has a repair in progress or a bill not paid yet. Finish that first, then return what is left.', 'conflict');
    if (Number(c.held) <= 0) throw new OrgError('Nothing is left to return: the reserve was spent on repairs.', 'invalid');
    const day = await today(tx);
    const [cur] = await tx.execute<{ id: string; starts: string }>(sql`select id, lower(term)::text as starts from property.management_agreements
      where property_id = ${c.property_id} and status = 'active' and term @> ${day}::date for update`);
    if (cur && cur.starts >= day) await tx.execute(sql`update property.management_agreements set reserve_target_minor = 0 where id = ${cur.id}`);
    else if (cur) {
      // Terms already in force are never edited: they end today and the same terms go on without a reserve.
      await tx.execute(sql`update property.management_agreements set term = daterange(lower(term), ${day}::date) where id = ${cur.id}`);
      await tx.execute(sql`insert into property.management_agreements (tenant_id, property_id, term, management_bp, fee_mode, fee_flat_minor, minimum_minor, reserve_target_minor)
        select tenant_id, property_id, daterange(${day}::date, null), management_bp, fee_mode, fee_flat_minor, minimum_minor, 0 from property.management_agreements where id = ${cur.id}`);
    }
    await tx.execute(sql`update property.owner_contributions set return_requested_at = now(), return_requested_by = ${actor.userId} where property_id = ${c.property_id} and is_reserve and status = 'received'`);
    await audit(tx, tenantId, actor, { type: 'owner_contribution', id }, 'reserve.return_requested', { heldMinor: Number(c.held), receivedMinor: Number(c.received) });
    return { property: c.property, amount: usdText(c.held) };
  });
}
