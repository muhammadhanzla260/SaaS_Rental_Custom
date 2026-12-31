/**
 * The deposit check (TREC §535.146, M&G plan page 9): each payment received must be in the trust account
 * by the close of the second working day after receipt, unless the parties agreed other timing in writing.
 * Staff record the deposit date (one bank deposit can carry several checks); processor payments and bank
 * transfers count as deposited the day they arrive.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { P } from '../domain/settings';
import { addWorkingDays } from '../domain/working-days';
import { settingTx } from './config';
import { run, today } from './run';

export type DepositState = 'waiting' | 'overdue' | 'on_time' | 'late' | 'exception';
export type DepositRow = {
  id: string; lease: string; tenant: string; property: string; method: string; amount: string; receivedOn: string; deadline: string;
  depositedOn: string | null; note: string | null; exception: string | null; state: DepositState;
};

const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute(q)) as T[];
const member = (actor: Actor) => {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
};

export function depositState(receivedOn: string, depositedOn: string | null, exception: string | null, days: number, todayIs: string): { deadline: string; state: DepositState } {
  const deadline = addWorkingDays(receivedOn, days);
  if (exception) return { deadline, state: 'exception' };
  if (depositedOn) return { deadline, state: depositedOn <= deadline ? 'on_time' : 'late' };
  return { deadline, state: todayIs > deadline ? 'overdue' : 'waiting' };
}

/** Payments received from a date on (default: the last 60 days), with their deadline and state. */
export async function depositCheckTx(tx: Tx, opts: { from?: string } = {}) {
  const days = await settingTx(tx, P.depositWorkingDays);
  const now = await today(tx);
  const list = await rows<Omit<DepositRow, 'deadline' | 'state'>>(tx, sql`
    select r.id, l.number as lease, c.display_name as tenant, p.name as property, r.method, r.amount_minor::text as amount,
      to_char(r.received_at, 'YYYY-MM-DD') as "receivedOn", r.deposited_on::text as "depositedOn", r.deposit_note as note, r.deposit_exception as exception
    from property.receipts r join property.leases l on l.id = r.lease_id and l.tenant_id = r.tenant_id
    join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
    join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
    where r.return_code is distinct from 'MISTAKE' and (r.received_at >= ${opts.from ?? null}::date or (${opts.from ?? null}::date is null and (r.received_at >= current_date - 60 or r.deposited_on is null)))
    order by r.received_at desc, r.id`);
  const out: DepositRow[] = list.map((r) => ({ ...r, ...depositState(r.receivedOn, r.depositedOn, r.exception, days, now) }));
  const count = (s: DepositState) => out.filter((r) => r.state === s).length;
  return { days, rows: out, overdue: count('overdue'), late: count('late'), waiting: count('waiting') };
}

export const depositCheck = (db: Db, tenantId: string, opts: { from?: string } = {}) => run(db, tenantId, (tx) => depositCheckTx(tx, opts));

const depositSchema = z.object({
  receiptIds: z.array(z.uuid()).min(1, 'Tick the payments in this deposit.').max(200),
  depositedOn: z.iso.date('Enter the deposit date.'),
  note: z.string().trim().max(500).optional(),
});

/** One bank deposit: the date it was made and the payments in it. */
export function recordDeposit(db: Db, tenantId: string, actor: Actor, input: z.input<typeof depositSchema>) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const d = depositSchema.parse(input);
    if (d.depositedOn > (await today(tx))) throw new OrgError('The deposit date cannot be in the future.', 'invalid');
    const list = await rows<{ id: string; received: string; deposited_on: string | null }>(tx, sql`
      select id, received_at::date::text as received, deposited_on::text from property.receipts where id = any(string_to_array(${d.receiptIds.join(",")}, ',')::uuid[]) for update`);
    if (list.length !== new Set(d.receiptIds).size) throw new OrgError('Payment not found.', 'not_found');
    for (const r of list) {
      if (r.deposited_on) throw new OrgError('One of these payments already has a deposit date.', 'conflict');
      if (d.depositedOn < r.received) throw new OrgError('A payment cannot be deposited before it was received.', 'invalid');
    }
    await tx.execute(sql`update property.receipts set deposited_on = ${d.depositedOn}::date, deposit_note = ${d.note ?? null} where id = any(string_to_array(${d.receiptIds.join(",")}, ',')::uuid[])`);
    await audit(tx, tenantId, actor, { type: 'workspace', id: tenantId }, 'receipt.deposited', { receiptIds: d.receiptIds, depositedOn: d.depositedOn });
    return list.length;
  });
}

/** The parties agreed in writing to other deposit timing for this payment. */
export function setDepositException(db: Db, tenantId: string, actor: Actor, receiptId: string, text: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const t = z.string().trim().min(5, 'Say what was agreed in writing, and where the agreement is kept.').max(500).parse(text);
    const r = await tx.execute(sql`update property.receipts set deposit_exception = ${t} where id = ${z.uuid().parse(receiptId)} returning id`);
    if (!r.length) throw new OrgError('Payment not found.', 'not_found');
    await audit(tx, tenantId, actor, { type: 'receipt', id: receiptId }, 'receipt.deposit_exception', { text: t });
  });
}
