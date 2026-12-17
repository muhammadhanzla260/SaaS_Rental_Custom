/** Read models for the staff screens. */
import { sql } from 'drizzle-orm';
import type { Db, Tx } from '../db';
import { run } from './run';
import { P, propertySettings } from '../domain/settings';
import { settingTx } from './config';
import { depositCheckTx } from './deposits';

const rows = async <T extends Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute<T>(q)) as T[];

export type TrustSummary = { ready: boolean; cash: number; ownerFunds: number; deposits: number; prepaid: number; feesDue: number; problems: number };

export function trustSummary(db: Db, tenantId: string): Promise<TrustSummary> {
  return run(db, tenantId, async (tx) => {
    const balances = await rows<{ code: string; n: string }>(tx, sql`
      select a.code, coalesce(sum(b.balance_minor), 0)::text as n from platform.ledger_accounts a
      join platform.books k on k.id = a.book_id and k.tenant_id = a.tenant_id and k.kind = 'trust'
      left join platform.ledger_balances b on b.account_id = a.id and b.tenant_id = a.tenant_id group by a.code`);
    const v = (code: string) => Number(balances.find((r) => r.code === code)?.n ?? 0);
    const [p] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from platform.ledger_exceptions where status = 'open'`);
    return { ready: balances.length > 0, cash: v('1000'), ownerFunds: v('2000'), deposits: v('2100'), prepaid: v('2110'), feesDue: v('2400'), problems: p!.n };
  });
}

export type MoneyProblem = { id: string; kind: string; what: string; amount: number; openedAt: string; owner: string | null; property: string | null };

/** Open ledger exceptions in plain words. Each closes on its own once the balance is back at zero or more. */
export function listMoneyProblems(db: Db, tenantId: string): Promise<MoneyProblem[]> {
  return run(db, tenantId, async (tx) => {
    const r = await rows<{ id: string; kind: string; amount: string; opened_at: string; owner: string | null; property: string | null }>(tx, sql`
      select x.id, x.kind, x.amount_minor::text as amount, x.opened_at::text,
        (select display_name from public.customers c where x.dim_key like 'p:%' and c.id::text = split_part(split_part(x.dim_key, '|', 1), ':', 2)) as owner,
        (select name from property.properties p where x.dim_key like '%|s:property:%' and p.id::text = split_part(x.dim_key, ':', 4)) as property
      from platform.ledger_exceptions x where x.status = 'open' order by x.opened_at`);
    const WHAT: Record<string, string> = {
      negative_client_balance: 'An owner balance is below zero (a payment bounced after money was paid out). It clears when the owner adds money or more rent comes in.',
      fee_owed_to_trust: 'Fees moved to operating came back with a bounced payment. Pay them back to the trust account.',
      reconciliation_difference: 'The bank and the books did not agree at the last reconciliation.',
      aged_suspense: 'Money has been waiting too long to be matched to a tenant.',
      late_deposit: 'Money was not deposited in time.',
      return_after_payout: 'A payment bounced after the owner was paid.',
    };
    return r.map((x) => ({ id: x.id, kind: x.kind, what: WHAT[x.kind] ?? x.kind, amount: Number(x.amount), openedAt: x.opened_at.slice(0, 10), owner: x.owner, property: x.property }));
  });
}

export type PropertyRow = { id: string; code: string; name: string; line1: string; city: string; owners: { name: string; shareBp: number }[]; tenant: string | null; managementBp: number; feeMode: 'percent' | 'flat' | 'flat_plus_percent' | 'greater_of'; feeFlat: number; reserve: number; leaseId: string | null };

const PROPERTY_SELECT = sql`
    select p.id, p.code, p.name, p.line1, p.city,
      coalesce((select json_agg(json_build_object('name', c.display_name, 'shareBp', s.share_bp)) from property.ownership_sets o
        join property.ownership_shares s on s.ownership_set_id = o.id and s.tenant_id = o.tenant_id
        join public.customers c on c.id = s.owner_party_id and c.tenant_id = s.tenant_id
        where o.property_id = p.id and o.effective @> current_date), '[]') as owners,
      coalesce((select management_bp from property.management_agreements m where m.property_id = p.id and m.status = 'active' and m.term @> current_date limit 1), 0) as "managementBp",
      coalesce((select fee_mode from property.management_agreements m where m.property_id = p.id and m.status = 'active' and m.term @> current_date limit 1), 'percent') as "feeMode",
      coalesce((select fee_flat_minor from property.management_agreements m where m.property_id = p.id and m.status = 'active' and m.term @> current_date limit 1), 0)::int as "feeFlat",
      coalesce((select reserve_target_minor from property.management_agreements m where m.property_id = p.id and m.status = 'active' and m.term @> current_date limit 1), 0)::int as reserve,
      (select id from property.leases l where l.property_id = p.id and l.status = 'active' limit 1) as "leaseId",
      (select c.display_name from property.leases l join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
        where l.property_id = p.id and l.status = 'active' limit 1) as tenant
    from property.properties p`;

export function listProperties(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<PropertyRow>(tx, sql`${PROPERTY_SELECT} order by p.code limit 500`));
}

/** Every home for a pick list: names only, so it stays quick with many homes (QA AC-07). */
export function propertyChoices(db: Db, tenantId: string): Promise<{ id: string; name: string }[]> {
  return run(db, tenantId, (tx) => rows<{ id: string; name: string }>(tx, sql`select id, name from property.properties order by code limit 5000`));
}

export type LeaseRow = { tenantPartyId: string; id: string; number: string; property: string; tenant: string; rent: number; owed: number; credit: number; startsOn: string; endsOn: string | null };

/** One page of a long list (QA AC-04): the rows, how many there are in all, and the search used. */
export type Paged<T> = { rows: T[]; total: number; page: number; pages: number; q: string };
export type PageOpts = { page?: number; q?: string; size?: number };

function paging(o: PageOpts, fallback: number) {
  const size = Math.min(Math.max(Math.trunc(o.size ?? fallback), 1), 200);
  const page = Math.max(Math.trunc(Number(o.page) || 1), 1);
  const q = (o.q ?? '').trim().slice(0, 100);
  // A search matches anywhere in the name; % and _ typed by a person are taken literally.
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return { size, page, q, like, offset: (page - 1) * size };
}
const paged = <T>(rows: T[], total: number, p: ReturnType<typeof paging>): Paged<T> =>
  ({ rows, total, page: p.page, pages: Math.max(Math.ceil(total / p.size), 1), q: p.q });

/** Homes a page at a time, searchable by name, code, street or city (QA AC-07). */
export function listPropertiesPage(db: Db, tenantId: string, opts: PageOpts = {}): Promise<Paged<PropertyRow>> {
  const p = paging(opts, 24);
  return run(db, tenantId, async (tx) => {
    const where = sql`(${p.q} = '' or p.name ilike ${p.like} or p.code::text ilike ${p.like} or p.line1 ilike ${p.like} or p.city ilike ${p.like})`;
    const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from property.properties p where ${where}`);
    const r = await rows<PropertyRow>(tx, sql`${PROPERTY_SELECT} where ${where} order by p.code limit ${p.size} offset ${p.offset}`);
    return paged(r, n!.n, p);
  });
}

/** Active leases with what each tenant owes, a page at a time, searchable by tenant, property or lease number. */
export function listLeases(db: Db, tenantId: string, opts: PageOpts = {}): Promise<Paged<LeaseRow>> {
  const p = paging(opts, 50);
  return run(db, tenantId, async (tx) => {
    const where = sql`l.status = 'active' and (${p.q} = '' or c.display_name ilike ${p.like} or p.name ilike ${p.like} or l.number ilike ${p.like})`;
    const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from property.leases l
      join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id where ${where}`);
    const r = await rows<Omit<LeaseRow, 'rent' | 'owed' | 'credit'> & { rent: string; billed: string; applied: string; received: string }>(tx, sql`
      select l.id, l.tenant_party_id as "tenantPartyId", l.number, p.name as property, c.display_name as tenant, l.rent_minor::text as rent, lower(l.occupancy)::text as "startsOn", l.term_ends_on::text as "endsOn",
        coalesce((select sum(amount_minor) from property.charges x where x.tenant_id = l.tenant_id and x.lease_id = l.id), 0)::text as billed,
        coalesce((select sum(a.amount_minor) from property.allocations a join property.charges x on x.id = a.charge_id and x.tenant_id = a.tenant_id
                  where x.tenant_id = l.tenant_id and x.lease_id = l.id and a.reversed_at is null), 0)::text as applied,
        coalesce((select sum(amount_minor) from property.receipts y where y.tenant_id = l.tenant_id and y.lease_id = l.id and y.status <> 'returned'), 0)::text as received
      from property.leases l join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
      where ${where} order by l.number limit ${p.size} offset ${p.offset}`);
    return paged(r.map((x): LeaseRow => ({ tenantPartyId: x.tenantPartyId, id: x.id, number: x.number, property: x.property, tenant: x.tenant, rent: Number(x.rent), owed: Number(x.billed) - Number(x.applied), credit: Number(x.received) - Number(x.applied), startsOn: x.startsOn, endsOn: x.endsOn })), n!.n, p);
  });
}

export type LeaseChoice = { id: string; number: string; tenantPartyId: string; tenant: string; property: string };

/** Every active lease for a pick list: names only, no money sums, so it stays quick with many homes. */
export function leaseChoices(db: Db, tenantId: string): Promise<LeaseChoice[]> {
  return run(db, tenantId, (tx) => rows<LeaseChoice>(tx, sql`
    select l.id, l.number, l.tenant_party_id as "tenantPartyId", c.display_name as tenant, p.name as property
    from property.leases l join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
    join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
    where l.status = 'active' order by c.display_name, p.name limit 5000`));
}

export type ReceiptRow = { id: string; lease: string; tenant: string; method: string; source: string; amount: string; status: 'pending' | 'cleared' | 'returned'; receivedAt: string };

/** Payments received, newest first, a page at a time; searchable by tenant or lease number, or by status. */
export function listReceipts(db: Db, tenantId: string, opts: PageOpts & { status?: string } = {}): Promise<Paged<ReceiptRow>> {
  const p = paging(opts, 50);
  const status = ['pending', 'cleared', 'returned'].includes(opts.status ?? '') ? opts.status! : '';
  return run(db, tenantId, async (tx) => {
    const where = sql`(${p.q} = '' or c.display_name ilike ${p.like} or l.number ilike ${p.like}) and (${status} = '' or r.status = ${status})`;
    const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from property.receipts r
      join property.leases l on l.id = r.lease_id and l.tenant_id = r.tenant_id
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id where ${where}`);
    const r = await rows<ReceiptRow>(tx, sql`
      select r.id, l.number as lease, c.display_name as tenant, r.method, r.source, r.amount_minor::text as amount, r.status,
        to_char(r.received_at, 'YYYY-MM-DD') as "receivedAt"
      from property.receipts r join property.leases l on l.id = r.lease_id and l.tenant_id = r.tenant_id
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
      where ${where} order by r.received_at desc, r.id limit ${p.size} offset ${p.offset}`);
    return paged(r, n!.n, p);
  });
}

export type OwnerRow = { partyId: string; name: string; phone: string | null; verifiedPhone: string | null; accountId: string | null; last4: string | null; accountStatus: string | null; requestedBy: string | null; usableFrom: string | null };

/** Every current owner with their newest bank account. */
export function listOwners(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<OwnerRow>(tx, sql`
    select c.id as "partyId", c.display_name as name, c.phone, c.verified_phone as "verifiedPhone",
      b.id as "accountId", b.account_number_last4 as last4, b.status as "accountStatus", b.requested_by as "requestedBy", b.usable_from::text as "usableFrom"
    from platform.party_roles r join public.customers c on c.id = r.party_id and c.tenant_id = r.tenant_id
    left join lateral (select id, account_number_last4, status, requested_by, usable_from from platform.party_bank_accounts x
      where x.party_id = c.id and x.status in ('active','pending_verification') order by x.requested_at desc limit 1) b on true
    where r.role = 'owner' and r.until is null order by c.display_name limit 500`));
}

export type BatchRow = { id: string; status: string; total: string; count: number; preparedBy: string; preparedByName: string; preparedAt: string; lines: { owner: string; property: string; amount: number; method: string }[] };

export function listPayoutBatches(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<BatchRow>(tx, sql`
    select b.id, b.status, b.total_minor::text as total, b.item_count as count, b.prepared_by as "preparedBy",
      coalesce(u.name, 'someone') as "preparedByName", to_char(b.prepared_at, 'YYYY-MM-DD HH24:MI') as "preparedAt",
      coalesce((select json_agg(json_build_object('owner', c.display_name, 'property', p.name, 'amount', i.amount_minor, 'method', i.method) order by c.display_name)
        from property.payout_items i join public.customers c on c.id = i.owner_party_id and c.tenant_id = i.tenant_id
        join property.properties p on p.id = i.property_id and p.tenant_id = i.tenant_id where i.batch_id = b.id), '[]') as lines
    from property.payout_batches b left join public.users u on u.id = b.prepared_by
    where b.status <> 'void' order by b.prepared_at desc limit 30`));
}

/** The values in force for the whole business. */
export function workspaceSettings(db: Db, tenantId: string): Promise<Record<string, unknown>> {
  return run(db, tenantId, async (tx) => {
    const out: Record<string, unknown> = {};
    for (const def of propertySettings.list('property')) out[def.key] = await settingTx(tx, def);
    return out;
  });
}

export type Progress = Record<'accounts' | 'property' | 'tenant' | 'billed' | 'paid' | 'cleared' | 'payout' | 'monthEnd', boolean>;

/** How far a workspace has come, for the "next step" guide. */
export function setupProgress(db: Db, tenantId: string): Promise<Progress> {
  return run(db, tenantId, async (tx) => {
    const [p] = await rows<Progress>(tx, sql`select
      exists (select 1 from platform.books) as accounts,
      exists (select 1 from property.properties) as property,
      exists (select 1 from property.leases) as tenant,
      exists (select 1 from property.charges) as billed,
      exists (select 1 from property.receipts) as paid,
      exists (select 1 from property.receipts where status = 'cleared') as cleared,
      exists (select 1 from property.payout_batches where status in ('approved', 'sent')) as payout,
      exists (select 1 from platform.reconciliations where status = 'approved') as "monthEnd"`);
    return p!;
  });
}

export type Attention = Record<'late' | 'clearing' | 'payouts' | 'months' | 'deposits' | 'overdue' | 'accounts' | 'renewals' | 'ownerFees' | 'insurance' | 'approvals' | 'emergencies' | 'vendorBills' | 'contributions' | 'depositsOverdue' | 'reviewsOverdue', number>;

/** What is waiting on someone, for the Overview. */
export function attention(db: Db, tenantId: string): Promise<Attention> {
  return run(db, tenantId, async (tx) => {
    const notice = await settingTx(tx, P.renewalNoticeDays);
    const [a] = await rows<Attention>(tx, sql`select
      (select count(distinct c.lease_id) from property.charges c join property.leases l on l.id = c.lease_id and l.tenant_id = c.tenant_id and l.status = 'active'
        where c.due_on < current_date and c.amount_minor > coalesce((select sum(x.amount_minor) from property.allocations x where x.charge_id = c.id and x.reversed_at is null), 0))::int as late,
      (select count(id) from property.receipts where status = 'pending')::int as clearing,
      (select count(id) from property.payout_batches where status = 'prepared')::int as payouts,
      (select count(id) from platform.reconciliations where status = 'prepared')::int as months,
      (select count(id) from property.deposit_dispositions where sent_at is null)::int as deposits,
      (select count(id) from property.deposit_dispositions where sent_at is null and due_on < current_date)::int as overdue,
      (select count(id) from platform.party_bank_accounts where status = 'pending_verification')::int as accounts,
      (select count(l.id) from property.leases l where l.status = 'active' and l.term_ends_on <= current_date + ${notice}::int
        and not exists (select 1 from property.lease_terms t where t.lease_id = l.id and t.status = 'offered'))::int as renewals,
      (select count(id) from property.owner_fees where status = 'open')::int as "ownerFees",
      (select count(*) from property.vendors where active and (insurance_expires_on is null or insurance_expires_on < current_date))::int as insurance,
      (select count(*) from property.spend_approvals where status = 'pending')::int as approvals,
      (select count(*) from property.work_orders where priority = 'emergency' and status not in ('completed','cancelled'))::int as emergencies,
      (select count(*) from property.vendor_bills where status = 'submitted')::int as "vendorBills",
      (select count(*) from property.owner_contributions where status = 'requested' or (status = 'received' and not cleared))::int as contributions,
      (select count(*) from property.compliance_reviews where status <> 'approved' and due_on < current_date)::int as "reviewsOverdue"`);
    return { ...a!, depositsOverdue: (await depositCheckTx(tx)).overdue };
  });
}
