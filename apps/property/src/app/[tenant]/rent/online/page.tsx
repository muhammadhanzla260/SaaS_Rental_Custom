import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { gatewayState, listOnlinePayments, paymentDesk } from '@rental/property/server';
import { Card, CardHeader, EmptyState, Notice, PageTitle, Pill } from '@rental/ui';
import {
  cancelAutopayAction, certifiedFundsAction, connectTestGatewayAction, gatewayEnabledAction, refundPaymentAction, resolveIssueAction, resumeAutopayAction, testBankEventAction, testDisputeAction,
} from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../../action-form';
import { Panel } from '../../panel';
import { Page, Table, Text, dollars, usd } from '../../ui';

export const metadata = { title: 'Online payments' };

const STATUS: Record<string, ['warning' | 'success' | 'danger' | 'neutral' | 'info', string]> = {
  started: ['neutral', 'At checkout'], pending: ['warning', 'On its way'], settled: ['success', 'Settled'], returned: ['danger', 'Bounced'],
  failed: ['danger', 'Failed'], cancelled: ['neutral', 'Cancelled'],
};

const DISPUTE: Record<string, string> = { warning: 'Bank is asking', open: 'Needs an answer', won: 'Won', lost: 'Lost' };

export default async function OnlinePaymentsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [gateway, online, desk] = await Promise.all([gatewayState(db, ctx.tenant.id), listOnlinePayments(db, ctx.tenant.id), paymentDesk(db, ctx.tenant.id)]);
  const money = ctx.can('property.money');
  // Refunds, undo, bounced and came-back are for admins only (the owner's rule, 19 Dec 2026).
  const approve = ctx.can('property.approve');
  const admin = ctx.can('settings.manage');

  return (
    <Page>
      <PageTitle title="Online payments" sub="Tenants pay from their portal or by autopay. Payments are detected and recorded by themselves; you only step in when one bounces." />
      <p className="text-sm"><Link href={`/${slug}/rent`} className="text-accent-text hover:underline">← Back to Rent</Link></p>

      <Card className="p-5" data-testid="gateway">
        <CardHeader title="Payment processor" sub="Payments go straight into your trust account. The processor's fees are billed to operating, or paid by the tenant if you choose that in Settings." />
        {!gateway ? (
          <div className="mt-3 flex flex-col gap-3">
            <Notice>No processor is connected, so you record payments by hand under Rent. That always works. To also take payments online, save your processor keys under <Link href={`/${slug}/connections`} className="font-semibold hover:underline">Connections</Link>. You can try every step now with the test processor; it moves no money.</Notice>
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

      {(desk.disputes.length > 0 || desk.issues.length > 0) && (
        <Card className="scroll-mt-20 p-5" id="problems" data-testid="payment-problems">
          <CardHeader title="Needs attention" sub="Chargebacks, and payments a person must check. You also get an email for each." />
          <ul className="mt-3 space-y-3">
            {desk.disputes.map((d) => {
              const open = d.status === 'open' || d.status === 'warning';
              return (
                <li key={d.id} className={`rounded-lg border p-3 text-sm ${open ? 'border-danger/40 bg-danger-bg' : 'border-subtle'}`} data-testid="dispute">
                  <p className="font-semibold">Chargeback: {usd(d.amount)} · {d.who} <Pill tone={open ? 'danger' : d.status === 'won' ? 'success' : 'neutral'}>{DISPUTE[d.status]}</Pill></p>
                  <p className="text-fg-3">{d.what}{d.reason ? ` · their bank says: ${d.reason}` : ''}</p>
                  {open && <p className="mt-1">{d.status === 'warning' ? 'No money was taken yet.' : 'The bank took the money while it decides, so it is out of the books.'} {d.due ? <strong>Answer by {d.due}{d.late ? ' (late)' : ''}.</strong> : null} Send the signed lease or agreement, the receipt and your messages with them. Do not refund it as well.</p>}
                  {open && d.provider === 'stripe' && <a href={`https://dashboard.stripe.com/disputes/${d.provider_ref}`} target="_blank" rel="noopener" className="mt-1 inline-block font-semibold text-accent-text hover:underline">Answer it in Stripe</a>}
                  {open && d.provider === 'test' && money && (
                    <div className="mt-2 flex gap-2">
                      <ActionForm action={testDisputeAction.bind(null, slug)} submit="We won (test)" variant="secondary" hidden={{ source: d.source, id: d.payment_id, outcome: 'won' }} />
                      <ActionForm action={testDisputeAction.bind(null, slug)} submit="We lost (test)" variant="ghost" hidden={{ source: d.source, id: d.payment_id, outcome: 'lost' }} />
                    </div>
                  )}
                </li>
              );
            })}
            {desk.issues.map((i) => (
              <li key={i.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-warning/40 p-3 text-sm" data-testid="payment-issue">
                <p className="min-w-0 flex-1 break-words">{i.what}. <span className="text-fg-3">Since {i.at}.</span></p>
                {money && <Panel label="Dealt with" title="What did you do about it?" sub="Kept with your name, for the record." action={resolveIssueAction.bind(null, slug)} submit="Save" hidden={{ id: i.id }} variant="secondary" plus={false}><Text label="What you did" name="note" id={`fix-${i.id}`} /></Panel>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="p-0" data-testid="online-payments">
        <div className="p-5 pb-2"><CardHeader title="Every online payment" sub={gateway?.test ? 'Rent, money from owners and application fees. With the test processor you play the bank.' : 'Rent, money from owners and application fees. Newest first.'} /></div>
        {desk.payments.length === 0 ? <EmptyState title="No online payments yet" /> : (
          <Table head={['When', 'Who', 'Amount', 'Status', '']}>
            {desk.payments.map((r) => {
              const left = Number(r.amount) - Number(r.back);
              const fighting = r.dispute === 'open' || r.dispute === 'warning';
              return (
                <tr key={r.id} data-testid="online-row">
                  <td>{r.at}{r.autopay && <span className="block text-xs text-fg-3">autopay</span>}</td>
                  <td>{r.who}<span className="block text-xs text-fg-3">{r.what}</span></td>
                  <td className="mono">{usd(r.amount)}{Number(r.fee) > 0 && <span className="block text-xs text-fg-3">+ {usd(r.fee)} fee paid by tenant</span>}</td>
                  <td><Pill tone={STATUS[r.status]![0]}>{STATUS[r.status]![1]}</Pill>
                    {Number(r.back) > 0 && <span className="block text-xs text-danger">{usd(r.back)} went back</span>}{r.dispute && <span className="block text-xs text-fg-3">Chargeback: {DISPUTE[r.dispute]?.toLowerCase()}</span>}</td>
                  <td>{money && (
                    <div className="flex flex-wrap justify-end gap-2">
                      {approve && r.status === 'settled' && left > 0 && !fighting && (
                        <Panel label="Refund" title={`Refund ${r.who}`} sub={`Goes back to the card or bank they paid with. Up to ${usd(left)}.${Number(r.fee) > 0 ? ' The processing fee is not returned.' : ''}`} action={refundPaymentAction.bind(null, slug)} submit="Send refund" hidden={{ key: randomUUID(), source: r.source, id: r.id }} variant="secondary" plus={false} testId="refund-form">
                          <Text label="Amount $" name="amount" id={`refund-${r.id}`} inputMode="decimal" defaultValue={dollars(left)} />
                          <Text label="Why" name="reason" id={`refund-why-${r.id}`} />
                        </Panel>
                      )}
                      {r.provider === 'test' && r.status === 'settled' && left > 0 && !r.dispute && <ActionForm action={testDisputeAction.bind(null, slug)} submit="Chargeback (test)" variant="ghost" hidden={{ source: r.source, id: r.id, outcome: 'open' }} />}
                      {r.source === 'rent' && r.provider === 'test' && r.status === 'pending' && (
                        <>
                          <ActionForm action={testBankEventAction.bind(null, slug)} submit="Bank settled it (test)" variant="secondary" hidden={{ id: r.id, outcome: 'settled' }} />
                          <ActionForm action={testBankEventAction.bind(null, slug)} submit="Bounce it (test)" variant="ghost" hidden={{ id: r.id, outcome: 'returned' }} confirm="Bounce this test payment? The returned-payment fee, autopay pause and certified-funds rules run as set in Settings." />
                        </>
                      )}
                    </div>
                  )}</td>
                </tr>
              );
            })}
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
