import { randomUUID } from 'node:crypto';
import { listLeases, listReceipts, portalStates, trustSummary } from '@rental/property/server';
import Link from 'next/link';
import { Card, CardHeader, EmptyState, Notice, PageTitle, Pill } from '@/components/kit/core';
import { billAction, bouncePaymentAction, lateFeesAction, clearPaymentAction, recordPaymentAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Invite } from '../invite-owner';
import { Choose, formRow, Page, Table, Text, today, usd } from '../ui';

export const metadata = { title: 'Rent' };

const METHOD: Record<string, string> = { ach: 'Online', check: 'Check', money_order: 'Money order', cashiers_check: "Cashier's check", transfer_in: 'Bank transfer' };
const TONE = { pending: 'warning', cleared: 'success', returned: 'danger' } as const;
const LABEL = { pending: 'Clearing', cleared: 'Cleared', returned: 'Bounced' } as const;

export default async function RentPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [leases, receipts, trust, portal] = await Promise.all([
    listLeases(db, ctx.tenant.id), listReceipts(db, ctx.tenant.id), trustSummary(db, ctx.tenant.id), portalStates(db, ctx.tenant.id, 'tenant'),
  ]);
  const money = ctx.can('property.money');
  const options = leases.map((l) => <option key={l.id} value={l.id}>{l.number} - {l.tenant}</option>);

  return (
    <Page>
      <PageTitle title="Rent" sub="Bill tenants and record what they pay. Online payments appear here by themselves once a processor is connected." />
      <Card className="p-0">
        {leases.length === 0 ? <EmptyState title="No leases yet" sub="Add a property and a tenant first." /> : (
          <Table head={['Lease', 'Tenant', 'Property', 'Rent', 'Owes', 'Paid ahead']}>
            {leases.map((l) => (
              <tr key={l.id}>
                <td className="mono">{l.number}</td><td>{l.tenant}</td><td>{l.property}</td>
                <td className="mono">{usd(l.rent)}</td><td className="mono font-semibold">{usd(l.owed)}</td><td className="mono">{usd(l.credit)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {ctx.can('property.manage') && leases.length > 0 && (
        <Card className="p-4">
          <CardHeader title="Tenant logins" sub="Tenants can see what they owe, their payments and their deposit." />
          {leases.map((l) => (
            <div key={l.id} className="mt-2 flex flex-col gap-1 border-t border-subtle pt-2">
              <p className="text-sm font-semibold">{l.tenant}</p>
              <Invite slug={slug} kind="tenant" partyId={l.tenantPartyId} state={portal.get(l.tenantPartyId) ?? null} />
            </div>
          ))}
        </Card>
      )}

      {money && leases.some((l) => l.owed > 0) && (
        <ActionForm action={lateFeesAction.bind(null, slug)} submit="Charge late fees now" variant="secondary" confirm="Charge a late fee on rent that is past the grace days and still unpaid?" />
      )}

      {money && leases.length > 0 && (
        <>
          <Card className="scroll-mt-20 p-4" id="bill">
            <CardHeader title="Bill rent or a deposit" sub="This records what the tenant owes. No money moves." />
            <ActionForm action={billAction.bind(null, slug)} submit="Bill" reset className={`mt-3 ${formRow}`} testId="bill-form">
              <Choose label="Lease" name="leaseId" id="billLease">{options}</Choose>
              <Choose label="What" name="code"><option value="rent">Rent</option><option value="deposit">Security deposit</option></Choose>
              <Text label="Amount $" name="amount" id="billAmount" inputMode="decimal" />
              <Text label="Due" name="dueOn" type="date" defaultValue={today(ctx.tenant.timezone)} />
            </ActionForm>
          </Card>
          {!trust.ready ? (
            <Notice kind="warning">To record payments, first <Link href={`/${slug}/property`} className="font-semibold underline">set up your bank accounts</Link>.</Notice>
          ) : (
          <Card className="scroll-mt-20 p-4" id="record">
            <CardHeader title="Record a payment" sub="Checks stay on hold until you mark them cleared. A bank transfer you can see in the account counts at once." />
            <ActionForm key={receipts.length} action={recordPaymentAction.bind(null, slug)} submit="Record payment" hidden={{ key: randomUUID() }} className={`mt-3 ${formRow}`} testId="payment-form">
              <Choose label="Lease" name="leaseId" id="payLease">{options}</Choose>
              <Text label="Amount $" name="amount" id="payAmount" inputMode="decimal" />
              <Text label="Date received" name="receivedOn" type="date" defaultValue={today(ctx.tenant.timezone)} max={today(ctx.tenant.timezone)} />
              <Choose label="Method" name="method">
                {(['check', 'money_order', 'cashiers_check', 'transfer_in'] as const).map((m) => <option key={m} value={m}>{METHOD[m]}</option>)}
              </Choose>
            </ActionForm>
          </Card>
          )}
        </>
      )}

      <Card className="scroll-mt-20 p-0" id="payments">
        {receipts.length === 0 ? <EmptyState title="No payments yet" /> : (
          <Table head={['Date', 'Lease', 'Tenant', 'How', 'Amount', 'Status', '']}>
            {receipts.map((r) => (
              <tr key={r.id}>
                <td>{r.receivedAt}</td><td className="mono">{r.lease}</td><td>{r.tenant}</td>
                <td>{METHOD[r.method]}{r.source === 'processor' && ' (detected)'}</td>
                <td className="mono">{usd(r.amount)}</td>
                <td><Pill tone={TONE[r.status]}>{LABEL[r.status]}</Pill></td>
                <td>
                  {money && r.status !== 'returned' && (
                    <div className="flex gap-2">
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
