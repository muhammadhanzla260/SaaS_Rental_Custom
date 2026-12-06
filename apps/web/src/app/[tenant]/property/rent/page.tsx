import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { listLeases, listReceipts, portalStates, trustSummary } from '@rental/property/server';
import { Card, CardHeader, EmptyState, Notice, PageTitle, Pill } from '@/components/kit/core';
import { billAction, bouncePaymentAction, clearPaymentAction, lateFeesAction, recordPaymentAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Invite } from '../invite-owner';
import { Panel } from '../panel';
import { Choose, Page, Table, Text, today, usd } from '../ui';

export const metadata = { title: 'Rent' };

const METHOD: Record<string, string> = { ach: 'Online', check: 'Check', money_order: 'Money order', cashiers_check: "Cashier's check", transfer_in: 'Bank transfer' };
const TONE = { pending: 'warning', cleared: 'success', returned: 'danger' } as const;
const LABEL = { pending: 'Clearing', cleared: 'Cleared', returned: 'Bounced' } as const;

export default async function RentPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ new?: string }> }) {
  const { tenant: slug } = await params;
  const open = (await searchParams).new;
  const ctx = await pageContext(slug, 'property.view');
  const [leases, receipts, trust, portal] = await Promise.all([
    listLeases(db, ctx.tenant.id), listReceipts(db, ctx.tenant.id), trustSummary(db, ctx.tenant.id), portalStates(db, ctx.tenant.id, 'tenant'),
  ]);
  const money = ctx.can('property.money');
  const options = leases.map((l) => <option key={l.id} value={l.id}>{l.tenant} · {l.property}</option>);
  const td = today(ctx.tenant.timezone);

  const actions = money && leases.length > 0 && (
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
        </Panel>
      )}
    </div>
  );

  return (
    <Page>
      <PageTitle title="Rent" sub="Who owes what, and the payments you have received." actions={actions} />
      <p className="-mt-2 text-sm"><Link href={`/${slug}/property/rent/online`} className="font-semibold text-accent-text hover:underline" data-testid="online-link">Online payments and autopay →</Link><span className="mx-2 text-fg-3">·</span><Link href={`/${slug}/property/rent/deposits`} className="font-semibold text-accent-text hover:underline" data-testid="deposits-link">Deposit check →</Link></p>
      {money && leases.length > 0 && !trust.ready && (
        <Notice kind="warning">To record payments, first <Link href={`/${slug}/property`} className="font-semibold underline">set up your bank accounts</Link>.</Notice>
      )}

      {leases.length === 0 ? (
        <Card className="p-0"><EmptyState title="No tenants yet" sub="Add a property and a tenant first." action={<Link href={`/${slug}/property/properties`} className="font-semibold text-accent-text underline">Go to Properties</Link>} /></Card>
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

      <Card className="scroll-mt-20 p-0" id="payments">
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-2">
          <CardHeader title="Payments received" sub="Mark a check cleared once your bank has the money. Only cleared money can be paid to owners." />
          {money && leases.some((l) => l.owed > 0) && (
            <ActionForm action={lateFeesAction.bind(null, slug)} submit="Charge late fees now" variant="secondary" confirm="Charge a late fee on rent that was not received within the grace days?" />
          )}
        </div>
        {receipts.length === 0 ? <EmptyState title="No payments yet" /> : (
          <Table fit head={['Received', 'Tenant', 'How', 'Amount', 'Status', '']}>
            {receipts.map((r) => (
              <tr key={r.id}>
                <td>{r.receivedAt}</td><td>{r.tenant}</td>
                <td>{METHOD[r.method]}{r.source === 'processor' && ' (detected)'}</td>
                <td className="mono">{usd(r.amount)}</td>
                <td><Pill tone={TONE[r.status]}>{LABEL[r.status]}</Pill></td>
                <td>
                  {money && r.status !== 'returned' && (
                    <div className="flex flex-wrap justify-end gap-2">
                      {r.status === 'pending' && <ActionForm action={clearPaymentAction.bind(null, slug)} submit="Mark cleared" variant="secondary" hidden={{ id: r.id }} />}
                      <ActionForm action={bouncePaymentAction.bind(null, slug)} submit="Mark bounced" confirm="Mark this payment bounced? Everything it paid is reversed, and this cannot be undone." variant="ghost" hidden={{ id: r.id }} />
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </Page>
  );
}
