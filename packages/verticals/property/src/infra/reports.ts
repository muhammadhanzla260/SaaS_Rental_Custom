/**
 * Reports (Phase D). Every report returns the same table shape, so one page shows it and one export
 * turns it into CSV or PDF. Figures come from the trust ledger and the property tables; reversals take
 * the kind and wording of the entry they reverse, as the owner statement does.
 */
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { fromCents, toMajorString } from '@rental/kernel';
import type { Db, Tx } from '../db';
import { decryptSecret, encryptSecret } from '@rental/platform-db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { usdText } from './notices';
import { renderPdf, type PdfColumn } from './pdf';
import { run, today } from './run';

export type ReportColumn = { key: string; label: string; kind?: 'text' | 'money' | 'number' | 'date'; width?: number };
export type ReportRow = Record<string, string | number | null>;
export type Report = { key: string; title: string; sub: string; columns: ReportColumn[]; rows: ReportRow[]; totals?: ReportRow; notes?: string[] };
export type ReportParams = { from?: string; to?: string; asOf?: string; days?: number; year?: number };
type ParamKind = 'none' | 'range' | 'days' | 'year';

export const REPORTS = [
  { key: 'rent_roll', group: 'Tenants', title: 'Rent roll', description: 'Every active lease: rent, dates, balance and deposit.', params: 'none' },
  { key: 'delinquency', group: 'Tenants', title: 'Who owes rent (aged)', description: 'Unpaid charges by how long they have been due.', params: 'none' },
  { key: 'receipts', group: 'Tenants', title: 'Payments received', description: 'Every payment in a date range, with how it was paid.', params: 'range' },
  { key: 'lease_expirations', group: 'Tenants', title: 'Leases ending', description: 'Leases that end within the days you choose.', params: 'days' },
  { key: 'deposits', group: 'Tenants', title: 'Deposits held', description: 'Security deposits held in trust, by lease.', params: 'none' },
  { key: 'owner_balances', group: 'Owners', title: 'Owner balances', description: "Each owner's money in trust, what is on hold, and what is free.", params: 'none' },
  { key: 'income_by_property', group: 'Owners', title: 'Income and spending by property', description: 'Rent, fees, repairs and payouts for each property in a date range.', params: 'range' },
  { key: 'trust_three_way', group: 'Trust account', title: 'Trust account check (three-way)', description: 'The bank, the books and what is owed to each client must agree.', params: 'none' },
  { key: 'company_income', group: 'Your company', title: 'Fees earned by month', description: 'Management, maintenance, placement, renewal and late-fee income.', params: 'range' },
  { key: 'vendor_payments', group: 'Vendors and repairs', title: 'Vendor payments', description: 'What each vendor was paid in a date range.', params: 'range' },
  { key: 'work_orders', group: 'Vendors and repairs', title: 'Repairs', description: 'Work orders opened in a date range, with cost and status.', params: 'range' },
] as const satisfies readonly { key: string; group: string; title: string; description: string; params: ParamKind }[];
export type ReportKey = (typeof REPORTS)[number]['key'];

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31.');
const n = (v: unknown) => Number(v ?? 0);
const rows = async <T>(tx: Tx, q: SQL) => Array.from(await tx.execute(q)) as T[];

/** Lines on the owner-funds account, reversals carrying the kind and memo of what they reverse. */
const ownerLines = (from: string, to: string) => sql`
  select j.party_id, j.subject_id as property_id, e.effective_on, coalesce(o.kind, e.kind) as kind, coalesce(ol.memo, j.memo) as memo, (j.credit_minor - j.debit_minor) as net
  from platform.journal_lines j
  join platform.journal_entries e on e.tenant_id = j.tenant_id and e.id = j.entry_id
  join platform.books b on b.tenant_id = e.tenant_id and b.id = e.book_id and b.kind = 'trust'
  join platform.ledger_accounts a on a.tenant_id = j.tenant_id and a.id = j.account_id and a.code = '2000'
  left join platform.journal_entries o on o.tenant_id = e.tenant_id and o.id = e.reverses_entry_id
  left join platform.journal_lines ol on ol.tenant_id = e.tenant_id and ol.entry_id = o.id and ol.line_no = j.line_no
  where e.effective_on between ${from}::date and ${to}::date`;

const CATEGORY = sql`case
  when memo = 'Management fee' then 'mgmt' when memo = 'Maintenance fee' then 'maint'
  when memo in ('Placement fee', 'Renewal fee', 'Owner fee') or kind = 'fee' then 'ownerfees'
  when memo in ('Late fee', 'Returned payment fee') then 'late' when memo like 'Repair:%' then 'repairs'
  when kind = 'payout' then 'payouts' when memo = 'Owner contribution' then 'contrib' when memo = 'Deposit deduction' then 'deposit'
  when kind = 'allocation' then 'rent' else 'other' end`;

async function build(tx: Tx, key: ReportKey, p: ReportParams): Promise<Report> {
  const t = await today(tx);
  const from = p.from ?? `${t.slice(0, 7)}-01`;
  const to = p.to ?? t;
  const range = `${from} to ${to}`;
  switch (key) {
    case 'rent_roll': {
      const r = await rows<ReportRow>(tx, sql`
        select p.name as property, u.label as unit, c.display_name as tenant, l.number as lease, l.rent_minor as rent, lower(l.occupancy)::text as starts, l.term_ends_on::text as ends,
          (coalesce((select sum(amount_minor) from property.charges x where x.lease_id = l.id), 0)
            - coalesce((select sum(a.amount_minor) from property.allocations a join property.charges x on x.id = a.charge_id and x.tenant_id = a.tenant_id where x.lease_id = l.id and a.reversed_at is null), 0)) as balance,
          coalesce((select sum(b.balance_minor) from platform.ledger_balances b join platform.ledger_accounts ac on ac.id = b.account_id and ac.tenant_id = b.tenant_id and ac.code = '2100'
            where b.subject_id = l.id::text), 0) as deposit
        from property.leases l join property.units u on u.id = l.unit_id and u.tenant_id = l.tenant_id
        join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
        join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
        where l.status = 'active' order by p.name, u.label`);
      return {
        key, title: 'Rent roll', sub: `Active leases on ${t}`, rows: r,
        columns: [{ key: 'property', label: 'Property', width: 3 }, { key: 'unit', label: 'Unit', width: 1.2 }, { key: 'tenant', label: 'Tenant', width: 2.6 }, { key: 'lease', label: 'Lease', width: 1.5 },
          { key: 'rent', label: 'Rent', kind: 'money', width: 1.5 }, { key: 'starts', label: 'Starts', kind: 'date', width: 1.5 }, { key: 'ends', label: 'Ends', kind: 'date', width: 1.5 },
          { key: 'balance', label: 'Owes', kind: 'money', width: 1.5 }, { key: 'deposit', label: 'Deposit', kind: 'money', width: 1.5 }],
        totals: { property: `${r.length} leases`, rent: sum(r, 'rent'), balance: sum(r, 'balance'), deposit: sum(r, 'deposit') },
      };
    }
    case 'delinquency': {
      const r = await rows<ReportRow>(tx, sql`
        with open as (
          select x.lease_id, (current_date - x.due_on) as age, x.amount_minor - coalesce((select sum(a.amount_minor) from property.allocations a where a.charge_id = x.id and a.reversed_at is null), 0) as open
          from property.charges x where x.due_on <= current_date)
        select p.name as property, c.display_name as tenant, c.phone,
          sum(open) filter (where age <= 30) as d30, sum(open) filter (where age between 31 and 60) as d60,
          sum(open) filter (where age between 61 and 90) as d90, sum(open) filter (where age > 90) as d90plus, sum(open) as total
        from open o join property.leases l on l.id = o.lease_id join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
        join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
        where o.open > 0 group by p.name, c.display_name, c.phone order by sum(open) desc`);
      return {
        key, title: 'Who owes rent (aged)', sub: `Unpaid charges due on or before ${t}`, rows: r,
        columns: [{ key: 'property', label: 'Property', width: 3 }, { key: 'tenant', label: 'Tenant', width: 2.6 }, { key: 'phone', label: 'Phone', width: 1.8 },
          { key: 'd30', label: '0-30 days', kind: 'money', width: 1.5 }, { key: 'd60', label: '31-60', kind: 'money', width: 1.4 }, { key: 'd90', label: '61-90', kind: 'money', width: 1.4 },
          { key: 'd90plus', label: 'Over 90', kind: 'money', width: 1.4 }, { key: 'total', label: 'Total', kind: 'money', width: 1.5 }],
        totals: { property: `${r.length} tenants`, d30: sum(r, 'd30'), d60: sum(r, 'd60'), d90: sum(r, 'd90'), d90plus: sum(r, 'd90plus'), total: sum(r, 'total') },
      };
    }
    case 'receipts': {
      const r = await rows<ReportRow>(tx, sql`
        select to_char(x.received_at, 'YYYY-MM-DD') as date, c.display_name as tenant, p.name as property,
          case x.method when 'ach' then 'Online' when 'card' then 'Card' when 'check' then 'Check' when 'money_order' then 'Money order' when 'cashiers_check' then 'Cashier''s check' else 'Bank transfer' end as method,
          case when x.return_code = 'MISTAKE' then 'Undone' when x.status = 'pending' then 'Clearing' when x.status = 'returned' then 'Bounced' when x.refunded_minor >= x.amount_minor then 'Given back' when x.refunded_minor > 0 then 'Part given back' else 'Cleared' end as status,
          case when x.status = 'returned' then x.amount_minor else x.amount_minor - x.refunded_minor end as amount
        from property.receipts x join property.leases l on l.id = x.lease_id and l.tenant_id = x.tenant_id
        join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
        join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
        where x.received_at::date between ${from}::date and ${to}::date order by x.received_at`);
      const good = r.filter((x) => x.status !== 'Bounced' && x.status !== 'Undone');
      return {
        key, title: 'Payments received', sub: range, rows: r,
        columns: [{ key: 'date', label: 'Date', kind: 'date', width: 1.4 }, { key: 'tenant', label: 'Tenant', width: 2.6 }, { key: 'property', label: 'Property', width: 3 },
          { key: 'method', label: 'How', width: 1.6 }, { key: 'status', label: 'Status', width: 1.2 }, { key: 'amount', label: 'Amount', kind: 'money', width: 1.5 }],
        totals: { date: `${r.length} payments`, amount: sum(good, 'amount') }, notes: ['The total leaves out bounced payments and money given back.'],
      };
    }
    case 'lease_expirations': {
      const days = p.days ?? 90;
      const r = await rows<ReportRow>(tx, sql`
        select l.term_ends_on::text as ends, (l.term_ends_on - current_date) as days, p.name as property, c.display_name as tenant, l.rent_minor as rent,
          coalesce((select case r.status when 'offered' then 'Offer made' when 'accepted' then 'Renewed' when 'declined' then 'Declined' else 'Withdrawn' end
            from property.lease_terms r where r.lease_id = l.id and r.kind = 'renewal' order by r.created_at desc limit 1), 'No offer yet') as renewal
        from property.leases l join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
        join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
        where l.status = 'active' and l.term_ends_on between current_date and current_date + ${days}::int order by l.term_ends_on`);
      return {
        key, title: 'Leases ending', sub: `Within ${days} days of ${t}`, rows: r,
        columns: [{ key: 'ends', label: 'Ends', kind: 'date', width: 1.4 }, { key: 'days', label: 'Days left', kind: 'number', width: 1 }, { key: 'property', label: 'Property', width: 3 },
          { key: 'tenant', label: 'Tenant', width: 2.6 }, { key: 'rent', label: 'Rent', kind: 'money', width: 1.5 }, { key: 'renewal', label: 'Renewal', width: 1.6 }],
      };
    }
    case 'deposits': {
      const r = await rows<ReportRow>(tx, sql`
        select p.name as property, c.display_name as tenant, l.number as lease, case l.status when 'active' then 'Living there' else 'Moved out' end as status, b.balance_minor as held
        from platform.ledger_balances b join platform.ledger_accounts ac on ac.id = b.account_id and ac.tenant_id = b.tenant_id and ac.code = '2100'
        join property.leases l on l.id::text = b.subject_id and l.tenant_id = b.tenant_id
        join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
        join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
        where b.balance_minor <> 0 order by p.name, c.display_name`);
      return {
        key, title: 'Deposits held', sub: `In trust on ${t}`, rows: r,
        columns: [{ key: 'property', label: 'Property', width: 3 }, { key: 'tenant', label: 'Tenant', width: 2.6 }, { key: 'lease', label: 'Lease', width: 1.5 }, { key: 'status', label: 'Status', width: 1.5 }, { key: 'held', label: 'Held', kind: 'money', width: 1.5 }],
        totals: { property: `${r.length} deposits`, held: sum(r, 'held') },
      };
    }
    case 'owner_balances': {
      const r = await rows<ReportRow>(tx, sql`
        with b as (
          select substr(split_part(b.dim_key, '|', 1), 3) as party, b.subject_id as property, b.dim_key, b.balance_minor, b.account_id
          from platform.ledger_balances b join platform.ledger_accounts ac on ac.id = b.account_id and ac.tenant_id = b.tenant_id and ac.code = '2000'
          join platform.books k on k.id = ac.book_id and k.tenant_id = ac.tenant_id and k.kind = 'trust')
        select c.display_name as owner, p.name as property, b.balance_minor as balance,
          coalesce((select sum(h.amount_minor) from platform.fund_holds h where h.released_at is null and h.account_id = b.account_id and h.dim_key = b.dim_key), 0) as held
        from b join public.customers c on c.id::text = b.party join property.properties p on p.id::text = b.property
        where b.balance_minor <> 0 order by c.display_name, p.name`);
      for (const x of r) x.free = n(x.balance) - n(x.held);
      return {
        key, title: 'Owner balances', sub: `In trust on ${t}`, rows: r,
        columns: [{ key: 'owner', label: 'Owner', width: 2.6 }, { key: 'property', label: 'Property', width: 3 }, { key: 'balance', label: 'Balance', kind: 'money', width: 1.5 },
          { key: 'held', label: 'On hold', kind: 'money', width: 1.5 }, { key: 'free', label: 'Free', kind: 'money', width: 1.5 }],
        totals: { owner: `${r.length} lines`, balance: sum(r, 'balance'), held: sum(r, 'held'), free: sum(r, 'free') },
        notes: ['On hold: payments not yet cleared. A reserve set for a property is kept back at payout time.'],
      };
    }
    case 'income_by_property': {
      const r = await rows<ReportRow>(tx, sql`
        with l as (${ownerLines(from, to)}), c as (select property_id, ${CATEGORY} as cat, net from l)
        select p.name as property,
          coalesce(sum(net) filter (where cat = 'rent'), 0) as rent, coalesce(sum(net) filter (where cat = 'late'), 0) as late,
          coalesce(sum(net) filter (where cat in ('deposit', 'contrib', 'other')), 0) as other,
          coalesce(sum(net) filter (where cat = 'mgmt'), 0) as mgmt, coalesce(sum(net) filter (where cat in ('ownerfees', 'maint')), 0) as fees,
          coalesce(sum(net) filter (where cat = 'repairs'), 0) as repairs, coalesce(sum(net) filter (where cat = 'payouts'), 0) as payouts, coalesce(sum(net), 0) as change
        from c join property.properties p on p.id = c.property_id group by p.name order by p.name`);
      return {
        key, title: 'Income and spending by property', sub: range, rows: r,
        columns: [{ key: 'property', label: 'Property', width: 3 }, { key: 'rent', label: 'Rent', kind: 'money', width: 1.5 }, { key: 'late', label: 'Late fees', kind: 'money', width: 1.4 },
          { key: 'other', label: 'Other in', kind: 'money', width: 1.4 }, { key: 'mgmt', label: 'Mgmt fee', kind: 'money', width: 1.4 }, { key: 'fees', label: 'Other fees', kind: 'money', width: 1.4 },
          { key: 'repairs', label: 'Repairs', kind: 'money', width: 1.4 }, { key: 'payouts', label: 'Paid to owner', kind: 'money', width: 1.5 }, { key: 'change', label: 'Net change', kind: 'money', width: 1.5 }],
        totals: { property: 'Total', ...Object.fromEntries(['rent', 'late', 'other', 'mgmt', 'fees', 'repairs', 'payouts', 'change'].map((k) => [k, sum(r, k)])) },
        notes: ['Owner shares only. Money going out shows as a negative amount. Other in: owner contributions and deposit deductions.'],
      };
    }
    case 'trust_three_way': {
      const bal = await rows<{ code: string; name: string; balance: string }>(tx, sql`
        select a.code, a.name, coalesce(sum(b.balance_minor), 0)::text as balance from platform.ledger_accounts a
        join platform.books k on k.id = a.book_id and k.tenant_id = a.tenant_id and k.kind = 'trust'
        left join platform.ledger_balances b on b.account_id = a.id and b.tenant_id = a.tenant_id group by a.code, a.name order by a.code`);
      const by = Object.fromEntries(bal.map((b) => [b.code, Number(b.balance)]));
      const [rec] = await rows<{ period: string; status: string }>(tx, sql`select x.period, x.status from platform.reconciliations x
        join platform.books k on k.id = x.book_id and k.tenant_id = x.tenant_id and k.kind = 'trust' order by x.period desc limit 1`);
      const bank = n(by['1000']) + n(by['1010']) + n(by['1020']);
      // Liability balances are kept on their normal (credit) side, so they read as positive amounts.
      const owed = n(by['2000']) + n(by['2100']) + n(by['2110']) + n(by['2400']);
      const r: ReportRow[] = [
        { line: 'Cash in the trust bank account (books)', amount: n(by['1000']) },
        { line: 'Checks and online payments not yet cleared', amount: n(by['1010']) + n(by['1020']) },
        { line: 'Total trust money', amount: bank },
        { line: 'Owed to owners', amount: n(by['2000']) },
        { line: 'Security deposits held', amount: n(by['2100']) },
        { line: 'Tenant money paid early', amount: n(by['2110']) },
        { line: 'Fees earned, not yet moved to operating', amount: n(by['2400']) },
        { line: 'Total owed to clients and the company', amount: owed },
        { line: 'Difference (must be 0)', amount: bank - owed },
      ];
      return {
        key, title: 'Trust account check (three-way)', sub: `On ${t}`, rows: r,
        columns: [{ key: 'line', label: 'Line', width: 6 }, { key: 'amount', label: 'Amount', kind: 'money', width: 2 }],
        notes: [rec ? `Last bank reconciliation: ${rec.period} (${rec.status}). The bank side is checked against the bank statement in Month end.` : 'No bank reconciliation yet: do one in Month end.',
          bank - owed === 0 ? 'The books balance.' : 'The books do not balance: tell your administrator at once.',
          ...(n(by['2400']) < 0 ? [`Fees moved to operating came back with a bounced payment: your company owes the trust account ${usdText(-n(by['2400']))}. Pay it back under Owner payouts.`] : []),
          ...(Object.entries(by).some(([c, v]) => ['2000', '2100', '2110'].includes(c) && v < 0) || bank < 0 ? ['Some client balances are below zero: see the money problems under Owner payouts.'] : [])],
      };
    }
    case 'company_income': {
      const r = await rows<ReportRow>(tx, sql`
        with l as (
          select to_char(e.effective_on, 'YYYY-MM') as month, coalesce(o.kind, e.kind) as kind, (j.credit_minor - j.debit_minor) as net
          from platform.journal_lines j join platform.journal_entries e on e.tenant_id = j.tenant_id and e.id = j.entry_id
          join platform.ledger_accounts a on a.tenant_id = j.tenant_id and a.id = j.account_id and a.code = '2400'
          join platform.books b on b.tenant_id = e.tenant_id and b.id = e.book_id and b.kind = 'trust'
          left join platform.journal_entries o on o.tenant_id = e.tenant_id and o.id = e.reverses_entry_id
          where e.effective_on between ${from}::date and ${to}::date)
        select month, coalesce(sum(net) filter (where kind = 'allocation'), 0) as rent_fees, coalesce(sum(net) filter (where kind = 'vendor_payment'), 0) as maint,
          coalesce(sum(net) filter (where kind = 'fee'), 0) as owner_fees, coalesce(sum(net) filter (where kind not in ('allocation', 'vendor_payment', 'fee', 'fee_transfer')), 0) as other,
          coalesce(sum(net) filter (where kind <> 'fee_transfer'), 0) as total
        from l group by month order by month`);
      return {
        key, title: 'Fees earned by month', sub: range, rows: r,
        columns: [{ key: 'month', label: 'Month', width: 1.4 }, { key: 'rent_fees', label: 'From rent (mgmt + late fees)', kind: 'money', width: 2.4 }, { key: 'maint', label: 'Maintenance fees', kind: 'money', width: 1.8 },
          { key: 'owner_fees', label: 'Placement, renewal, minimum', kind: 'money', width: 2.4 }, { key: 'other', label: 'Other', kind: 'money', width: 1.4 }, { key: 'total', label: 'Total', kind: 'money', width: 1.6 }],
        totals: { month: 'Total', ...Object.fromEntries(['rent_fees', 'maint', 'owner_fees', 'other', 'total'].map((k) => [k, sum(r, k)])) },
        notes: ['Earned in trust. Moving it to the operating account (Owner payouts → Move fees) does not change these figures.'],
      };
    }
    case 'vendor_payments': {
      const r = await rows<ReportRow>(tx, sql`
        select c.display_name as vendor, coalesce(v.trade, '') as trade, count(*)::int as bills, sum(i.amount_minor) as paid, sum(i.markup_minor) as markup,
          case when v.gets_1099 then 'Yes' else 'No' end as gets1099, coalesce(v.w9_status, 'missing') as w9
        from property.vendor_payment_items i join platform.journal_entries e on e.id = i.journal_entry_id and e.tenant_id = i.tenant_id
        join public.customers c on c.id = i.vendor_party_id and c.tenant_id = i.tenant_id
        left join property.vendors v on v.party_id = i.vendor_party_id and v.tenant_id = i.tenant_id
        where e.effective_on between ${from}::date and ${to}::date
          and not exists (select 1 from platform.journal_entries x where x.reverses_entry_id = e.id and x.tenant_id = e.tenant_id)
        group by c.display_name, v.trade, v.gets_1099, v.w9_status order by sum(i.amount_minor) desc`);
      return {
        key, title: 'Vendor payments', sub: range, rows: r,
        columns: [{ key: 'vendor', label: 'Vendor', width: 3 }, { key: 'trade', label: 'Trade', width: 1.8 }, { key: 'bills', label: 'Bills', kind: 'number', width: 0.8 },
          { key: 'paid', label: 'Paid', kind: 'money', width: 1.5 }, { key: 'markup', label: 'Your fee', kind: 'money', width: 1.4 }, { key: 'gets1099', label: '1099', width: 0.8 }, { key: 'w9', label: 'W-9', width: 1.2 }],
        totals: { vendor: `${r.length} vendors`, bills: sum(r, 'bills'), paid: sum(r, 'paid'), markup: sum(r, 'markup') },
      };
    }
    case 'work_orders': {
      const r = await rows<ReportRow>(tx, sql`
        select w.number, w.created_at::date::text as opened, p.name as property, w.title, w.category, w.priority, w.status, coalesce(v.display_name, '') as vendor,
          w.estimate_minor as estimate, coalesce((select sum(b.amount_minor) from property.vendor_bills b where b.work_order_id = w.id and b.status <> 'void'), 0) as billed,
          w.completed_at::date::text as done
        from property.work_orders w join property.properties p on p.id = w.property_id and p.tenant_id = w.tenant_id
        left join public.customers v on v.id = w.vendor_party_id and v.tenant_id = w.tenant_id
        where w.created_at::date between ${from}::date and ${to}::date order by w.created_at`);
      return {
        key, title: 'Repairs', sub: range, rows: r,
        columns: [{ key: 'number', label: 'Job', width: 1.3 }, { key: 'opened', label: 'Opened', kind: 'date', width: 1.3 }, { key: 'property', label: 'Property', width: 2.4 }, { key: 'title', label: 'What', width: 3 },
          { key: 'priority', label: 'Priority', width: 1.1 }, { key: 'status', label: 'Status', width: 1.2 }, { key: 'vendor', label: 'Vendor', width: 2 },
          { key: 'billed', label: 'Billed', kind: 'money', width: 1.4 }, { key: 'done', label: 'Done', kind: 'date', width: 1.3 }],
        totals: { number: `${r.length} jobs`, billed: sum(r, 'billed') },
      };
    }
  }
}

const sum = (r: ReportRow[], k: string) => r.reduce((s, x) => s + n(x[k]), 0);

const paramsSchema = z.object({
  from: date.optional(), to: date.optional(), days: z.number().int().min(1).max(730).optional(), year: z.number().int().min(2020).max(2100).optional(),
}).refine((p) => !p.from || !p.to || p.from <= p.to, 'The start date must be before the end date.');

export async function runReport(db: Db, tenantId: string, key: string, params: ReportParams = {}): Promise<Report> {
  const def = REPORTS.find((r) => r.key === key);
  if (!def) throw new OrgError('Report not found.', 'not_found');
  const p = paramsSchema.parse(params);
  return run(db, tenantId, async (tx) => {
    const r = await build(tx, def.key, p);
    // Postgres sends big numbers as text: amounts and counts become numbers here, once.
    const nums = r.columns.filter((c) => c.kind === 'money' || c.kind === 'number').map((c) => c.key);
    for (const row of r.rows) for (const k of nums) if (row[k] !== null && row[k] !== undefined) row[k] = Number(row[k]);
    return r;
  });
}

// --- exports --------------------------------------------------------------------------------------

const major = (v: number) => toMajorString(fromCents(v, 'USD'));
const money = (v: unknown) => (v === null || v === undefined || v === '' ? '' : major(n(v)));

/**
 * One CSV cell. Text a spreadsheet could run as a formula (even after leading spaces) gets a leading
 * apostrophe first, then the cell is quoted if needed: neutralise before quoting (QA JG-06).
 */
export function csvCell(v: unknown, numeric = false): string {
  let s = v === null || v === undefined ? '' : String(v);
  // A phone number (+1 210 555 0100) cannot run as a formula, so it is left as typed (QA AM-09).
  const harmless = (numeric && /^-?\d+(\.\d+)?$/.test(s)) || /^\+[\d\s().-]+$/.test(s);
  if (/^\s*[=+\-@\t\r]/.test(s) && !harmless) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** CSV for spreadsheets: amounts as plain numbers, and text that could run as a formula made safe. */
export function reportCsv(r: Report): string {
  const cell = (c: ReportColumn, v: unknown) => (c.kind === 'money' ? money(v) : csvCell(v, c.kind === 'number'));
  const lines = [r.columns.map((c) => cell({ key: '', label: '' }, c.label)).join(',')];
  for (const row of r.rows) lines.push(r.columns.map((c) => cell(c, row[c.key])).join(','));
  if (r.totals) lines.push(r.columns.map((c) => cell(c, r.totals![c.key])).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

export function reportPdf(r: Report, business: string): Buffer {
  const show = (c: ReportColumn, v: unknown) => (c.kind === 'money' ? (v === null || v === undefined || v === '' ? '' : usdText(n(v))) : v === null || v === undefined ? '' : String(v));
  const columns: PdfColumn[] = r.columns.map((c) => ({ label: c.label, width: c.width ?? 1.5, align: c.kind === 'money' || c.kind === 'number' ? 'right' : 'left' }));
  return renderPdf({
    title: r.title, subtitle: [business, r.sub], footer: `${business} · ${r.title}`,
    blocks: [
      { kind: 'table', columns, rows: r.rows.map((row) => r.columns.map((c) => show(c, row[c.key]))), total: r.totals ? r.columns.map((c) => show(c, r.totals![c.key])) : undefined },
      ...(r.notes?.length ? [{ kind: 'text' as const, lines: r.notes, size: 8.5 }] : []),
    ],
  });
}

// --- tax profiles and 1099s -------------------------------------------------------------------------

const tinContext = (tenantId: string) => `property-tin:${tenantId}`;
const tinSchema = z.object({
  partyId: z.uuid(),
  legalName: z.string().trim().min(1, 'Enter the legal name from the W-9.').max(200),
  tinType: z.enum(['ssn', 'ein']),
  tin: z.string().transform((s) => s.replace(/\D/g, '')).pipe(z.string().length(9, 'A TIN has 9 digits.')),
  w9ReceivedOn: date.nullish(),
});

/** Save a payee's W-9 details. The full number is sealed; screens only ever show the last 4. */
export function saveTaxProfile(db: Db, tenantId: string, actor: Actor, input: z.input<typeof tinSchema>) {
  return run(db, tenantId, async (tx) => {
    const t = tinSchema.parse(input);
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    await tx.execute(sql`insert into property.tax_profiles (tenant_id, party_id, legal_name, tin_type, tin_last4, tin_enc, w9_received_on, updated_by)
      values (${tenantId}, ${t.partyId}, ${t.legalName}, ${t.tinType}, ${t.tin.slice(-4)}, ${encryptSecret(t.tin, undefined, tinContext(tenantId))}, ${t.w9ReceivedOn ?? null}, ${actor.userId})
      on conflict (tenant_id, party_id) do update set legal_name = excluded.legal_name, tin_type = excluded.tin_type, tin_last4 = excluded.tin_last4,
        tin_enc = excluded.tin_enc, w9_received_on = excluded.w9_received_on, updated_by = excluded.updated_by, updated_at = now()`);
    // The vendor list shows W-9 state from here on.
    await tx.execute(sql`update property.vendors set w9_status = 'received', tax_id_last4 = ${t.tin.slice(-4)} where party_id = ${t.partyId}`);
    await audit(tx, tenantId, actor, { type: 'customer', id: t.partyId }, 'tax_profile.saved', { tinType: t.tinType });
  });
}

export type Form1099Row = {
  form: '1099-NEC' | '1099-MISC'; partyId: string; name: string; legalName: string | null; address: string; tinType: string | null; tinLast4: string | null;
  amount: number; meets: boolean; missing: string[]; filedAt: string | null; filedRef: string | null;
};

async function forms1099Tx(tx: Tx, year: number) {
  const threshold = year <= 2025 ? 60_000 : await settingTx(tx, P.form1099ThresholdMinor);
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const nec = await rows<{ party: string; amount: string }>(tx, sql`
    select i.vendor_party_id as party, sum(i.amount_minor)::text as amount from property.vendor_payment_items i
    join platform.journal_entries e on e.id = i.journal_entry_id and e.tenant_id = i.tenant_id
    join property.vendors v on v.party_id = i.vendor_party_id and v.tenant_id = i.tenant_id and v.gets_1099
    where e.effective_on between ${from}::date and ${to}::date
      and not exists (select 1 from platform.journal_entries x where x.reverses_entry_id = e.id and x.tenant_id = e.tenant_id)
    group by i.vendor_party_id`);
  const misc = (await settingTx(tx, P.owners1099Misc)) ? await rows<{ party: string; amount: string }>(tx, sql`
    with l as (${ownerLines(from, to)}), c as (select party_id, ${CATEGORY} as cat, net from l)
    select party_id as party, sum(net)::text as amount from c where cat in ('rent', 'late') group by party_id having sum(net) > 0`) : [];
  const out: Form1099Row[] = [];
  for (const [form, list] of [['1099-NEC', nec], ['1099-MISC', misc]] as const) {
    for (const x of list) {
      const [p] = await rows<{ name: string; legal: string | null; type: string | null; last4: string | null; line1: string | null; city: string | null; region: string | null; postal: string | null; filed_at: string | null; filed_ref: string | null }>(tx, sql`
        select c.display_name as name, t.legal_name as legal, t.tin_type as type, coalesce(t.tin_last4, v.tax_id_last4) as last4, c.line1, c.city, c.region, c.postal_code as postal,
          to_char(f.filed_at, 'YYYY-MM-DD') as filed_at, f.filed_ref
        from public.customers c left join property.tax_profiles t on t.party_id = c.id and t.tenant_id = c.tenant_id
        left join property.vendors v on v.party_id = c.id and v.tenant_id = c.tenant_id
        left join property.tax_filings f on f.party_id = c.id and f.tenant_id = c.tenant_id and f.tax_year = ${year} and f.form = ${form}
        where c.id = ${x.party}`);
      const amount = Number(x.amount);
      const missing = [!p!.type && 'TIN (W-9)', !p!.line1 && 'address'].filter((m): m is string => !!m);
      out.push({
        form, partyId: x.party, name: p!.name, legalName: p!.legal, address: [p!.line1, p!.city, p!.region, p!.postal].filter(Boolean).join(', '), tinType: p!.type, tinLast4: p!.last4,
        amount, meets: amount >= threshold, missing, filedAt: p!.filed_at, filedRef: p!.filed_ref,
      });
    }
  }
  out.sort((a, b) => a.form.localeCompare(b.form) || b.amount - a.amount);
  return { year, threshold, rows: out };
}

export const forms1099 = (db: Db, tenantId: string, year: number) => run(db, tenantId, (tx) => forms1099Tx(tx, z.number().int().min(2020).max(2100).parse(year)));

/** Mark a 1099 as filed (with the e-file reference). Recorded once; it cannot be changed. */
export function mark1099Filed(db: Db, tenantId: string, actor: Actor, input: { year: number; form: string; partyId: string; ref?: string | null }) {
  return run(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    const form = z.enum(['1099-NEC', '1099-MISC']).parse(input.form);
    const { rows: list } = await forms1099Tx(tx, input.year);
    const row = list.find((r) => r.form === form && r.partyId === input.partyId);
    if (!row) throw new OrgError('Nothing to report for this payee.', 'not_found');
    if (row.missing.length) throw new OrgError(`Add the ${row.missing.join(' and ')} first.`, 'invalid');
    const r = await tx.execute(sql`insert into property.tax_filings (tenant_id, tax_year, form, party_id, amount_minor, filed_ref, filed_by)
      values (${tenantId}, ${input.year}, ${form}, ${input.partyId}, ${row.amount}, ${input.ref?.trim() || null}, ${actor.userId}) on conflict do nothing returning id`);
    if (!r.length) throw new OrgError('Already marked as filed.', 'conflict');
    await audit(tx, tenantId, actor, { type: 'customer', id: input.partyId }, 'form_1099.filed', { year: input.year, form, amountMinor: row.amount });
  });
}

/**
 * The 1099 file for an e-file service: one row per form at or over the threshold. `fullTin` puts the
 * whole number in (audited); otherwise it is masked.
 */
export function forms1099Csv(db: Db, tenantId: string, actor: Actor, year: number, fullTin: boolean) {
  return run(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    const { rows: list } = await forms1099Tx(tx, year);
    const [payer] = await rows<{ name: string; legal: string | null; tax_id: string | null; line1: string | null; city: string | null; region: string | null; postal: string | null }>(tx, sql`
      select name, legal_name as legal, tax_id, line1, city, region, postal_code as postal from public.tenants where id = ${tenantId}`);
    const head = ['Tax year', 'Form', 'Box', 'Payer name', 'Payer TIN', 'Recipient name', 'TIN type', 'Recipient TIN', 'Address', 'City', 'State', 'ZIP', 'Amount'];
    const q = (s: string) => csvCell(s);
    const lines = [head.join(',')];
    for (const r of list.filter((x) => x.meets)) {
      const [p] = await rows<{ enc: string | null; line1: string | null; city: string | null; region: string | null; postal: string | null }>(tx, sql`
        select t.tin_enc as enc, c.line1, c.city, c.region, c.postal_code as postal from public.customers c
        left join property.tax_profiles t on t.party_id = c.id and t.tenant_id = c.tenant_id where c.id = ${r.partyId}`);
      const tin = fullTin && p!.enc ? decryptSecret(p!.enc, undefined, tinContext(tenantId)) : r.tinLast4 ? `*****${r.tinLast4}` : '';
      lines.push([String(year), r.form, r.form === '1099-NEC' ? '1' : '1 (Rents)', payer!.legal || payer!.name, payer!.tax_id ?? '', r.legalName ?? r.name, (r.tinType ?? '').toUpperCase(), tin,
        p!.line1 ?? '', p!.city ?? '', p!.region ?? '', p!.postal ?? '', major(r.amount)].map(q).join(','));
    }
    if (fullTin) await audit(tx, tenantId, actor, { type: 'workspace', id: tenantId }, 'form_1099.exported_full_tin', { year, forms: lines.length - 1 });
    return '﻿' + lines.join('\r\n') + '\r\n';
  });
}
