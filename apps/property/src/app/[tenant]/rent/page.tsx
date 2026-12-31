import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { leaseChoices, listLeases, listReceipts, portalStates, trustSummary } from '@rental/property/server';
import { Card, CardHeader, EmptyState, Notice, PageTitle, Pill } from '@rental/ui';
import { billAction, bouncePaymentAction, clearPaymentAction, lateFeesAction, recordPaymentAction, voidPaymentAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Invite } from '../invite-owner';
import { Panel } from '../panel';
import { Choose, ListSearch, Page, Pager, Table, Text, today, usd } from '../ui';

export const metadata = { title: 'Rent' };

const METHOD: Record<string, string> = { ach: 'Online', card: 'Card', check: 'Check', money_order: 'Money order', cashiers_check: "Cashier's check", transfer_in: 'Bank transfer' };
const TONE = { pending: 'warning', cleared: 'success', returned: 'danger' } as const;
const LABEL = { pending: 'Clearing', cleared: 'Cleared', returned: 'Bounced' } as const;

type Search = { new?: string; q?: string; page?: string; pq?: string; pp?: string; status?: string };

export default async function RentPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<Search> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const open = sp.new;
  const ctx = await pageContext(slug, 'property.view');
  // Both lists come a page at a time, so the screen stays quick with a thousand homes (QA AC-04).
  const [leasePage, receiptPage, choices, trust, portal] = await Promise.all([
    listLeases(db, ctx.tenant.id, { q: sp.q, page: Number(sp.page) }), listReceipts(db, ctx.tenant.id, { q: sp.pq, page: Number(sp.pp), status: sp.status }),
    leaseChoices(db, ctx.tenant.id), trustSummary(db, ctx.tenant.id), portalStates(db, ctx.tenant.id, 'tenant'),
  ]);
  const leases = leasePage.rows;
  const receipts = receiptPage.rows;
  const base = `/${slug}/rent`;
  const leaseQuery = { q: sp.q, page: sp.page };
  const payQuery = { pq: sp.pq, pp: sp.pp, status: sp.status };
  const money = ctx.can('property.money');
  // Refunds, undo, bounced and came-back are for admins only (the owner's rule, 19 Dec 2026).
  const approve = ctx.can('property.approve');
  const options = choices.map((l) => <option key={l.id} value={l.id}>{l.tenant} · {l.property}</option>);
  const td = today(ctx.tenant.timezone);

  const actions = money && choices.length > 0 && (
    <div className="flex flex-wrap gap-2">
      <Panel label="Bill rent" title="Bill rent or a deposit" sub="This records what the tenant owes. No money moves." action={billAction.bind(null, slug)} submit="Save bill" testId="bill-form" variant="secondary" defaultOpen={open === 'bill'}>
        <Choose label="Tenant" name="leaseId">{options}</Choose>
        <Choose label="What for" name="code"><option value="rent">Rent</option><option value="deposit">Security deposit</option></Choose>
        <Text label="Amount $" name="amount" inputMode="decimal" />
        <Text label="Due on" name="dueOn" type="date" defaultValue={td} />
      </Panel>
      {trust.ready && (
        <Panel label="Record payment" title="Record a payment" sub="A check stays on hold until you mark it cleared. A bank transfer you can already see in the account counts at once." action={recordPaymentAction.bind(null, slug)} submit="Save payment" testId="payment-form" hidden={{ key: randomUUID() }} defaultOpen={open === 'payment'}>
          <Choose label="Tenant" name="leaseId">{options}</Choose>
          <Text label="Amount $" name="amount" inputMode="decimal" />
          <Choose label="How they paid" name="method">
            {(['check', 'money_order', 'cashiers_check', 'transfer_in'] as const).map((m) => <option key={m} value={m}>{METHOD[m]}</option>)}
          </Choose>
          <Text label="Date you received it" name="receivedOn" type="date" defaultValue={td} max={td} hint="Late fees go by this date" />
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="again" className="mt-1" /> <span>This is a second payment of the same amount (only needed if we warn you)</span></label>
        </Panel>
      )}
    </div>
  );

  return (
    <Page>
      <PageTitle title="Rent" sub="Who owes what, and the payments you have received." actions={actions} />
      <p className="-mt-2 text-sm"><Link href={`/${slug}/rent/online`} className="font-semibold text-accent-text hover:underline" data-testid="online-link">Online payments and autopay →</Link><span className="mx-2 text-fg-3">·</span><Link href={`/${slug}/rent/deposits`} className="font-semibold text-accent-text hover:underline" data-testid="deposits-link">Deposit check →</Link></p>
      {money && choices.length > 0 && !trust.ready && (
        <Notice kind="warning">To record payments, first <Link href={`/${slug}`} className="font-semibold underline">set up your bank accounts</Link>.</Notice>
      )}

      {choices.length > 0 && (
        <ListSearch base={base} name="q" value={leasePage.q} placeholder="Find a tenant, property or lease" keep={payQuery} testId="lease-search" />
      )}
      {choices.length === 0 ? (
        <Card className="p-0"><EmptyState title="No tenants yet" sub="Add a property and a tenant first." action={<Link href={`/${slug}/properties`} className="font-semibold text-accent-text underline">Go to Properties</Link>} /></Card>
      ) : leases.length === 0 ? (
        <Card className="p-0"><EmptyState title="No tenant matches that search" /></Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {leases.map((l) => (
            <Card key={l.id} className="flex flex-col gap-3 p-5" data-testid="lease-card">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-base font-bold">{l.tenant}</p>
                  <p className="truncate text-sm text-fg-3">{l.property} · {usd(l.rent)} a month</p>
                </div>
                <Pill tone={l.owed > 0 ? 'danger' : 'success'}>{l.owed > 0 ? 'Owes money' : 'Paid up'}</Pill>
              </div>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div><dt className="text-fg-3">Owes now</dt><dd className={`mono text-lg font-bold ${l.owed > 0 ? 'text-danger' : ''}`}>{usd(l.owed)}</dd></div>
                <div><dt className="text-fg-3">Paid early</dt><dd className="mono text-lg font-bold">{usd(l.credit)}</dd></div>
              </dl>
              {ctx.can('property.manage') && (
                <div className="border-t border-subtle pt-3"><Invite slug={slug} kind="tenant" partyId={l.tenantPartyId} state={portal.get(l.tenantPartyId) ?? null} /></div>
              )}
            </Card>
          ))}
        </div>
      )}
      <Pager base={base} param="page" page={leasePage.page} pages={leasePage.pages} total={leasePage.total} query={{ ...payQuery, q: sp.q }} testId="lease-pager" />

      <Card className="scroll-mt-20 p-0" id="payments">
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-2">
          <CardHeader title="Payments received" sub="Mark a check cleared once your bank has the money. Only cleared money can be paid to owners." />
          {money && choices.length > 0 && (
            <ActionForm action={lateFeesAction.bind(null, slug)} submit="Charge late fees now" variant="secondary" confirm="Charge a late fee on rent that was not received within the grace days?" />
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 px-5 pb-3">
          <ListSearch base={base} name="pq" value={receiptPage.q} placeholder="Find a payment by tenant or lease" keep={{ ...leaseQuery, status: sp.status }} hash="payments" testId="payment-search" />
          <nav aria-label="Show payments" className="flex flex-wrap gap-1 text-sm">
            {([['', 'All'], ['pending', 'Clearing'], ['cleared', 'Cleared'], ['returned', 'Bounced']] as const).map(([v, label]) => {
              const on = (sp.status ?? '') === v;
              const qs = new URLSearchParams(Object.entries({ ...leaseQuery, pq: sp.pq, status: v }).filter((e): e is [string, string] => !!e[1])).toString();
              return <a key={v} href={`${base}${qs ? `?${qs}` : ''}#payments`} aria-current={on ? 'true' : undefined} className={`inline-flex min-h-11 items-center rounded-md px-3 font-semibold ${on ? 'bg-accent text-on-accent' : 'hover:bg-surface-2'}`}>{label}</a>;
            })}
          </nav>
        </div>
        {receipts.length === 0 ? <EmptyState title={receiptPage.q || sp.status ? 'No payment matches' : 'No payments yet'} /> : (
          <Table fit head={['Received', 'Tenant', 'How', 'Amount', 'Status', '']}>
            {receipts.map((r) => (
              <tr key={r.id}>
                <td>{r.receivedAt}</td><td>{r.tenant}</td>
                <td>{METHOD[r.method]}{r.source === 'processor' && ' (detected)'}</td>
                <td className="mono">{usd(r.amount)}</td>
                <td><Pill tone={r.returnCode === 'MISTAKE' ? 'neutral' : TONE[r.status]}>{r.returnCode === 'MISTAKE' ? 'Undone' : LABEL[r.status]}</Pill>{Number(r.refunded) > 0 && <span className="block text-xs text-fg-3">{usd(r.refunded)} given back</span>}</td>
                <td>
                  {money && r.status !== 'returned' && (
                    <div className="flex flex-wrap justify-end gap-2">
                      {r.status === 'pending' && <ActionForm action={clearPaymentAction.bind(null, slug)} submit="Mark cleared" variant="secondary" hidden={{ id: r.id }} />}
                      {approve && r.source === 'manual' && (
                        <Panel label="Undo" title={`Undo ${usd(r.amount)} from ${r.tenant}`} sub="For a payment typed in by mistake. The tenant owes it again, with no bounced-payment fee." action={voidPaymentAction.bind(null, slug)} submit="Undo payment" hidden={{ id: r.id }} variant="secondary" plus={false} testId="undo-payment">
                          <Text label="What was wrong" name="reason" id={`undo-${r.id}`} />
                        </Panel>
                      )}
                      {approve && <ActionForm action={bouncePaymentAction.bind(null, slug)} submit="Mark bounced" confirm="Mark this payment bounced? Everything it paid is reversed, and this cannot be undone." variant="ghost" hidden={{ id: r.id }} />}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
        <Pager base={base} param="pp" page={receiptPage.page} pages={receiptPage.pages} total={receiptPage.total} query={{ ...leaseQuery, pq: sp.pq, status: sp.status }} hash="payments" testId="payment-pager" />
      </Card>
    </Page>
  );
}
