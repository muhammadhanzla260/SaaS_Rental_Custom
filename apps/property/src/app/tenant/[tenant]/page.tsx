import Link from 'next/link';
import { notFound } from 'next/navigation';
import { portalDocuments, portalFor, tenantOverview, tenantPayState, emergencyPhone, tenantRepairs, tenantRepairsToConfirm, tenantRenewals } from '@rental/property/server';
import { ActionForm } from '../../[tenant]/action-form';
import { Panel } from '../../[tenant]/panel';
import { cancelMyAutopayAction, confirmRepairAction, enrollAutopayAction, renewalAnswerAction, startPaymentAction } from './actions';
import { StripeAutopay } from './stripe-pay';
import { PortalDocuments } from '../../[tenant]/portal-documents';
import { Card, CardHeader, EmptyState, Kpi, LinkButton, Notice, PageTitle, Pill } from '@rental/ui';
import { requireUser } from '@/server/context';
import { db } from '@/server/db';
import { appUrl, publicBrokerNotices } from '@rental/property/server';
import { TrecNotices } from '../../trec-notices';
import { Choose, dollars, Table, Text, usd } from '../../[tenant]/ui';

export const metadata = { title: 'My rent' };

const METHOD: Record<string, string> = { ach: 'Online', card: 'Card', check: 'Check', money_order: 'Money order', cashiers_check: "Cashier's check", transfer_in: 'Bank transfer' };
const STATUS = { pending: ['warning', 'Clearing'], cleared: ['success', 'Received'], returned: ['danger', 'Bounced'] } as const;

export default async function TenantPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const user = await requireUser(`/tenant/${slug}`);
  const me = /^[a-z0-9-]{1,60}$/.test(slug) ? await portalFor(db, user.id, slug, 'tenant') : null;
  if (!me) notFound();
  const { leases, charges, payments, deposits } = await tenantOverview(db, me.tenant_id, me.party_id);
  const docs = await portalDocuments(db, me.tenant_id, 'tenant', me.party_id);
  const pay = await tenantPayState(db, me.tenant_id, me.party_id);
  const repairs = leases.length ? await tenantRepairs(db, me.tenant_id, me.party_id) : [];
  const emergency = leases.length ? await emergencyPhone(db, me.tenant_id) : null;
  const toConfirm = leases.length ? await tenantRepairsToConfirm(db, me.tenant_id, me.party_id) : [];
  const renewals = leases.length ? await tenantRenewals(db, me.tenant_id, me.party_id) : [];
  const sum = (k: 'owed' | 'deposit') => leases.reduce((s, l) => s + Number(l[k]), 0);

  return (
    <main id="main" className="mx-auto flex w-full max-w-[760px] flex-col gap-5 px-4 py-6">
      <PageTitle title={`Hello, ${me.party_name.split(' ')[0]}`} sub={leases.map((l) => `${l.property}, ${l.line1} · ${usd(l.rent)} a month`).join(' · ') || me.business} />
      <div className="grid grid-cols-2 gap-3">
        <Kpi label="You owe" value={usd(sum('owed'))} sub={sum('owed') > 0 ? 'Billed and not yet paid' : 'Nothing due'} />
        <Kpi label="Deposit held" value={usd(sum('deposit'))} sub="Settled when you move out" />
      </div>
      {renewals.map((r) => (
        <Card key={r.id} className="flex flex-col gap-3 p-4" data-testid="renewal-offer">
          <CardHeader title={`Stay at ${r.property}?`} sub={`Your new lease: ${usd(r.rent)} a month from ${r.startsOn}${r.endsOn ? ` to ${r.endsOn}` : ', month to month'}. Answer by ${r.expiresOn}.`} />
          <div className="flex flex-wrap gap-2">
            <ActionForm action={renewalAnswerAction.bind(null, slug)} submit="Yes, renew my lease" size="lg" hidden={{ id: r.id, answer: 'accepted' }} testId="renewal-yes" confirm={`Renew at ${usd(r.rent)} a month from ${r.startsOn}?`} />
            <ActionForm action={renewalAnswerAction.bind(null, slug)} submit="No, I will move out" size="lg" variant="secondary" hidden={{ id: r.id, answer: 'declined' }} testId="renewal-no" confirm="Turn down the renewal? Your manager will contact you about moving out." />
          </div>
        </Card>
      ))}
      {toConfirm.map((r) => (
        <Card key={r.id} className="flex flex-col gap-3 p-4" data-testid="confirm-repair">
          <CardHeader title={`Is it fixed? ${r.title}`} sub={`The vendor marked this done on ${r.completed}${r.note ? `: ${r.note}` : ''}.`} />
          <div className="flex flex-wrap gap-2">
            <ActionForm action={confirmRepairAction.bind(null, slug)} submit="Yes, it's fixed" size="lg" hidden={{ id: r.id, fixed: 'yes' }} testId="repair-fixed" />
            <Panel label="No, still a problem" title="Still not fixed" sub="Tell us what is still wrong. We will send someone back." action={confirmRepairAction.bind(null, slug)} submit="Send" hidden={{ id: r.id, fixed: 'no' }} variant="secondary" plus={false} testId="repair-not-fixed">
              <Text label="What is still wrong?" name="feedback" />
            </Panel>
          </div>
        </Card>
      ))}
      {leases.length > 0 && (
        <Card className="flex flex-col gap-3 p-4" data-testid="repairs">
          <CardHeader title="Something broken?" sub={`Take a photo and tell us. For fire, gas or flooding call 911 first, then ${emergency ? `our emergency line ${emergency}` : 'the office'}.`} />
          <LinkButton href={`/tenant/${slug}/repairs/new`} size="lg" data-testid="report-problem">Report a problem</LinkButton>
          {repairs.length > 0 && (
            <ul className="flex flex-col gap-2 text-sm">
              {repairs.map((r) => (
                <li key={r.id} data-testid="repair-row">
                  <Link href={`/tenant/${slug}/repairs/${r.id}`} className="flex min-h-14 items-center justify-between gap-2 rounded-lg border border-subtle p-3 hover:bg-surface-2">
                    <span className="min-w-0"><span className="font-semibold">{r.title}</span><span className="block text-xs text-fg-3">{r.number} · reported {r.reported}</span></span>
                    <Pill tone={r.status === 'completed' ? 'success' : r.status === 'cancelled' ? 'neutral' : r.status === 'scheduled' ? 'info' : 'warning'}>
                      {r.status === 'completed' ? 'Fixed' : r.status === 'cancelled' ? 'Closed' : r.status === 'scheduled' ? `Booked for ${r.scheduled_on}` : r.status === 'assigned' ? 'Repair person found' : r.checked ? 'Being arranged' : 'Received'}
                    </Pill>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {pay.leases.map((l) => {
        const auto = pay.autopay.find((a) => a.lease_id === l.leaseId);
        const fee = l.feePayer === 'tenant' && (l.feeFlat > 0 || l.feeBp > 0) ? ` A fee of ${l.feeFlat ? usd(l.feeFlat) : ''}${l.feeFlat && l.feeBp ? ' plus ' : ''}${l.feeBp ? `${l.feeBp / 100}%` : ''} is added for paying online.` : '';
        return (
          <Card key={l.leaseId} className="flex flex-col gap-3 p-4" data-testid="pay-card">
            <CardHeader title={pay.leases.length > 1 ? `Pay for ${l.property}` : 'Pay rent'} sub={l.blocked ? undefined : `Paid straight from your bank account.${fee}`} />
            {l.blocked ? <Notice>{l.blocked} Pay {me.business} by {l.certified ? "money order, cashier's check or bank transfer" : 'check or bank transfer'}; it appears here once they record it.</Notice> : (
              <div className="flex flex-wrap gap-2">
                <Panel label="Pay now" title="Pay online" sub={`You owe ${usd(Math.max(l.owed, 0))}.${fee}`} action={startPaymentAction.bind(null, slug)} submit="Continue to payment" hidden={{ leaseId: l.leaseId }} testId="pay-now" plus={false}>
                  <Text label="Amount $" name="amount" inputMode="decimal" defaultValue={dollars(Math.max(l.owed, 0) || l.rent)} />
                  {l.recent && <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="again" className="mt-1" /> <span>Pay again: you already paid {usd(l.recent.amount)} on {l.recent.on}. Tick only if you really mean a second payment of the same amount.</span></label>}
                </Panel>
              </div>
            )}
            {(pay.test || pay.sandbox) && !l.blocked && <p className="text-xs font-semibold text-warning">TEST MODE: no real money moves.</p>}
            {auto ? (
              <div className="rounded-xl border border-subtle p-3 text-sm" data-testid="autopay-on">
                <p className="font-semibold">Autopay {auto.status === 'active' ? 'is on' : 'is paused'}</p>
                <p className="text-fg-3">Day {auto.day_of_month} of each month, up to {usd(auto.max_minor)}, from {auto.method_label}. Agreed {auto.consented_at}.</p>
                {auto.paused_reason && <p className="text-warning">{auto.paused_reason}. Your manager can turn it back on.</p>}
                <ActionForm action={cancelMyAutopayAction.bind(null, slug)} submit="Cancel autopay" variant="ghost" hidden={{ id: auto.id }} confirm="Cancel autopay? Future rent will not be taken automatically." />
              </div>
            ) : !l.autopayBlocked && pay.provider === 'stripe' ? (
              <StripeAutopay slug={slug} leaseId={l.leaseId} rentCents={l.rent} business={me.business} />
            ) : !l.autopayBlocked && (
              <Panel label="Set up autopay" title="Set up autopay" sub="We take what you owe on the day you pick, never more than your limit. Cancel any time here." action={enrollAutopayAction.bind(null, slug)} submit="Turn on autopay" hidden={{ leaseId: l.leaseId }} testId="autopay-form" variant="secondary" plus={false}>
                <Choose label="Day of the month" name="day" defaultValue="1">{Array.from({ length: 28 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}</Choose>
                <Text label="Most to take in a month $" name="max" inputMode="decimal" defaultValue={Math.ceil((l.rent * 1.1) / 100)} hint="At least one month of rent" />
                <Text label="Last 4 digits of your bank account" name="last4" inputMode="numeric" maxLength={4} />
                <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="agree" className="mt-1" /> <span>I authorize {me.business} to debit this bank account on the day above each month for the rent and charges then due, up to my limit, until I cancel autopay here. A cancellation at least 3 business days before the debit day stops that month&apos;s payment.</span></label>
              </Panel>
            )}
          </Card>
        );
      })}
      {deposits.map((d, i) => (
        <Card key={i} className="p-4">
          <CardHeader title="Your deposit after moving out" sub={`Moved out ${d.movedOut}`} />
          {d.lines.map((l, j) => <p key={j} className="text-sm">{l.description}: <span className="mono">{usd(l.amountMinor)}</span></p>)}
          <p className="mt-1 text-sm font-semibold">Held {usd(d.held)} · kept {usd(d.applied)} · {d.sentOn ? `refund of ${usd(d.refund)} sent ${d.sentOn}` : `refund of ${usd(d.refund)} approved, being sent`}</p>
        </Card>
      ))}
      <Card className="p-4">
        <CardHeader title="Your payments" />
        {payments.length === 0 ? <EmptyState title="No payments yet" /> : (
          <Table fit head={['Date', 'How', 'Amount', 'Status']}>
            {payments.map((p, i) => (
              <tr key={i}><td>{p.date}</td><td>{METHOD[p.method]}</td><td className="mono">{usd(p.amount)}</td>
                <td><Pill tone={STATUS[p.status][0]}>{STATUS[p.status][1]}</Pill>{Number(p.refunded) > 0 && <span className="block text-xs text-fg-3">{usd(p.refunded)} sent back</span>}</td></tr>
            ))}
          </Table>
        )}
      </Card>
      <Card className="p-4">
        <CardHeader title="What you were billed" />
        {charges.length === 0 ? <EmptyState title="Nothing billed yet" /> : (
          <Table fit head={['Due', 'For', 'Amount', 'Paid']}>
            {charges.map((c, i) => (
              <tr key={i}><td>{c.due}</td><td>{c.code === 'deposit' ? 'Security deposit' : c.code === 'late_fee' ? 'Late fee' : c.code === 'returned_fee' ? 'Bounced payment fee' : 'Rent'}</td><td className="mono">{usd(c.amount)}</td><td className="mono">{usd(c.paid)}</td></tr>
            ))}
          </Table>
        )}
      </Card>
      <PortalDocuments base={`/tenant/${slug}`} docs={docs} />
      <TrecNotices notices={await publicBrokerNotices(db, slug, appUrl())} />
    </main>
  );
}
