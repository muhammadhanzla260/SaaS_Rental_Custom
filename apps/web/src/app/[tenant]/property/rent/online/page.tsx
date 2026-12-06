import Link from 'next/link';
import { gatewayState, listOnlinePayments } from '@rental/property/server';
import { Card, CardHeader, EmptyState, Notice, PageTitle, Pill } from '@/components/kit/core';
import {
  cancelAutopayAction, certifiedFundsAction, connectTestGatewayAction, gatewayEnabledAction, resumeAutopayAction, testBankEventAction,
} from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../../action-form';
import { Page, Table, usd } from '../../ui';

export const metadata = { title: 'Online payments' };

const STATUS: Record<string, ['warning' | 'success' | 'danger' | 'neutral' | 'info', string]> = {
  started: ['neutral', 'At checkout'], pending: ['warning', 'On its way'], settled: ['success', 'Settled'], returned: ['danger', 'Bounced'],
  failed: ['danger', 'Failed'], cancelled: ['neutral', 'Cancelled'],
};

export default async function OnlinePaymentsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [gateway, online] = await Promise.all([gatewayState(db, ctx.tenant.id), listOnlinePayments(db, ctx.tenant.id)]);
  const money = ctx.can('property.money');
  const admin = ctx.can('settings.manage');

  return (
    <Page>
      <PageTitle title="Online payments" sub="Tenants pay from their portal or by autopay. Payments are detected and recorded by themselves; you only step in when one bounces." />
      <p className="text-sm"><Link href={`/${slug}/property/rent`} className="text-accent-text hover:underline">← Back to Rent</Link></p>

      <Card className="p-5" data-testid="gateway">
        <CardHeader title="Payment processor" sub="Payments go straight into your trust account. The processor's fees are billed to operating, or paid by the tenant if you choose that in Settings." />
        {!gateway ? (
          <div className="mt-3 flex flex-col gap-3">
            <Notice>No processor is connected, so you record payments by hand under Rent. That always works. To also take payments online, save your processor keys under <Link href={`/${slug}/property/connections`} className="font-semibold hover:underline">Connections</Link>. You can try every step now with the test processor; it moves no money.</Notice>
            {admin && <ActionForm action={connectTestGatewayAction.bind(null, slug)} submit="Connect the test processor" testId="connect-test-gateway" />}
          </div>
        ) : (
          <div className="mt-3 flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Pill tone={gateway.enabled ? 'success' : 'neutral'}>{gateway.enabled ? 'On' : 'Off'}</Pill>
              {gateway.test && <Pill tone="warning">TEST processor: no real money moves</Pill>}
            </div>
            <p className="text-sm text-fg-3">Webhook address for the processor: <span className="mono break-all">{gateway.webhookUrl}</span></p>
            {admin && (
              <div className="flex flex-wrap gap-2">
                <ActionForm action={gatewayEnabledAction.bind(null, slug)} submit={gateway.enabled ? 'Turn online payments off' : 'Turn online payments on'} variant="secondary" hidden={{ on: String(!gateway.enabled) }} />
                {gateway.test && <ActionForm action={connectTestGatewayAction.bind(null, slug)} submit="New secret" variant="ghost" confirm="Make a new webhook secret? The old one stops working at once." />}
              </div>
            )}
          </div>
        )}
      </Card>

      <Card className="p-0" data-testid="online-payments">
        <div className="p-5 pb-2"><CardHeader title="Online payments" sub={gateway?.test ? 'With the test processor you play the bank: settle a payment, or bounce it to see what happens.' : 'Newest first.'} /></div>
        {online.requests.length === 0 ? <EmptyState title="No online payments yet" /> : (
          <Table head={['When', 'Tenant', 'Amount', 'Status', '']}>
            {online.requests.map((r) => (
              <tr key={r.id} data-testid="online-row">
                <td>{r.at}{r.autopay && <span className="block text-xs text-fg-3">autopay</span>}</td>
                <td>{r.tenant}<span className="block text-xs text-fg-3">{r.property}</span></td>
                <td className="mono">{usd(r.amount)}{Number(r.fee) > 0 && <span className="block text-xs text-fg-3">+ {usd(r.fee)} fee paid by tenant</span>}</td>
                <td><Pill tone={STATUS[r.status]![0]}>{STATUS[r.status]![1]}</Pill></td>
                <td>{money && r.provider === 'test' && r.status === 'pending' && (
                  <div className="flex justify-end gap-2">
                    <ActionForm action={testBankEventAction.bind(null, slug)} submit="Bank settled it (test)" variant="secondary" hidden={{ id: r.id, outcome: 'settled' }} />
                    <ActionForm action={testBankEventAction.bind(null, slug)} submit="Bounce it (test)" variant="ghost" hidden={{ id: r.id, outcome: 'returned' }} confirm="Bounce this test payment? The returned-payment fee, autopay pause and certified-funds rules run as set in Settings." />
                  </div>
                )}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-0" data-testid="autopay">
        <div className="p-5 pb-2"><CardHeader title="Autopay" sub="Tenants set it up in their portal and agree to the wording shown. A bounced payment pauses it until you turn it back on." /></div>
        {online.autopay.length === 0 ? <EmptyState title="Nobody uses autopay yet" /> : (
          <Table head={['Tenant', 'Day', 'Limit', 'Account', 'Status', '']}>
            {online.autopay.map((a) => (
              <tr key={a.id}>
                <td>{a.tenant}<span className="block text-xs text-fg-3">{a.property} · agreed {a.consented}</span>
                  <details className="text-xs text-fg-3"><summary className="cursor-pointer">What they agreed to</summary><p className="mt-1 max-w-md whitespace-pre-wrap">{a.consent}</p></details></td>
                <td>{a.day}</td><td className="mono">{usd(a.max)}</td><td>{a.label}</td>
                <td><Pill tone={a.status === 'active' ? 'success' : 'warning'}>{a.status === 'active' ? 'On' : 'Paused'}</Pill>{a.reason && <span className="block text-xs text-fg-3">{a.reason}</span>}</td>
                <td>{money && <div className="flex justify-end gap-2">
                  {a.status === 'paused' && !a.certified && <ActionForm action={resumeAutopayAction.bind(null, slug)} submit="Turn back on" variant="secondary" hidden={{ id: a.id }} />}
                  <ActionForm action={cancelAutopayAction.bind(null, slug)} submit="Cancel" variant="ghost" hidden={{ id: a.id }} confirm="Cancel this tenant's autopay?" />
                </div>}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-0" data-testid="certified">
        <div className="p-5 pb-2"><CardHeader title="Certified funds only" sub="After repeated bounced payments (see Settings) a tenant can pay only by money order, cashier's check or bank transfer." /></div>
        {online.certified.length === 0 ? <EmptyState title="Nobody is on certified funds" /> : (
          <Table head={['Tenant', 'Property', 'Why', '']}>
            {online.certified.map((c) => (
              <tr key={c.leaseId}><td>{c.tenant}</td><td>{c.property}</td><td>{c.note ?? '-'}</td>
                <td>{money && <div className="flex justify-end"><ActionForm action={certifiedFundsAction.bind(null, slug)} submit="Accept checks again" variant="secondary" hidden={{ leaseId: c.leaseId, on: 'false' }} /></div>}</td></tr>
            ))}
          </Table>
        )}
      </Card>
    </Page>
  );
}
