import { notFound } from 'next/navigation';
import { portalDocuments, portalFor, tenantOverview, tenantPayState, emergencyPhone, tenantRepairs, tenantRepairsToConfirm, WO_CATEGORIES, WO_CATEGORY_LABELS } from '@rental/property/server';
import { ActionForm } from '../../[tenant]/property/action-form';
import { Panel } from '../../[tenant]/property/panel';
import { cancelMyAutopayAction, confirmRepairAction, enrollAutopayAction, requestRepairAction, startPaymentAction } from './actions';
import { StripeAutopay } from './stripe-pay';
import { PortalDocuments } from '../../[tenant]/property/portal-documents';
import { Card, CardHeader, EmptyState, Kpi, Notice, PageTitle, Pill } from '@/components/kit/core';
import { requireUser } from '@/server/context';
import { db } from '@/server/db';
import { Choose, dollars, Table, Text, usd } from '../../[tenant]/property/ui';
import { FilePick } from '../../[tenant]/property/file-pick';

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
  const sum = (k: 'owed' | 'deposit') => leases.reduce((s, l) => s + Number(l[k]), 0);

  return (
    <main id="main" className="mx-auto flex w-full max-w-[760px] flex-col gap-5 px-4 py-6">
      <PageTitle title={`Hello, ${me.party_name.split(' ')[0]}`} sub={leases.map((l) => `${l.property}, ${l.line1} · ${usd(l.rent)} a month`).join(' · ') || me.business} />
      <div className="grid grid-cols-2 gap-3">
        <Kpi label="You owe" value={usd(sum('owed'))} sub={sum('owed') > 0 ? 'Billed and not yet paid' : 'Nothing due'} />
        <Kpi label="Deposit held" value={usd(sum('deposit'))} sub="Settled when you move out" />
      </div>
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
                <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="agree" className="mt-1" /> <span>I authorise {me.business} to debit this bank account on the day above each month for the rent and charges then due, up to my limit, until I cancel autopay here. A cancellation at least 3 business days before the debit day stops that month&apos;s payment.</span></label>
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
                <td><Pill tone={STATUS[p.status][0]}>{STATUS[p.status][1]}</Pill></td></tr>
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardHeader title="Repairs" sub={`Something broken? Tell us here. For fire, gas or flooding call 911 first, then ${emergency ? `our emergency line ${emergency}` : 'the office'}.`} />
            <Panel label="Report a repair" title="Report a repair" sub="Photos help us send the right person." action={requestRepairAction.bind(null, slug)} submit="Send" testId="repair-form">
              <Text label="What needs fixing?" name="title" hint="E.g. Kitchen sink is leaking" />
              <Choose label="Kind" name="category" defaultValue="general">{WO_CATEGORIES.map((c) => <option key={c} value={c}>{WO_CATEGORY_LABELS[c]}</option>)}</Choose>
              <label className="flex flex-col gap-1 text-sm font-semibold">More detail
                <textarea name="description" rows={3} maxLength={4000} className="rounded-lg border border-subtle bg-surface px-3 py-2 font-normal" />
              </label>
              <FilePick name="photos" label="Photos (up to 3)" button="Add photos" accept="image/*" multiple photo large hint="Optional. A photo helps us send the right person." />
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="urgent" className="mt-1" /> <span>It is urgent (no water, no heat or AC in extreme weather, a leak that is spreading, a door that will not lock)</span></label>
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="enter" className="mt-1" /> <span>The repair person may come in if I am not home</span></label>
              <Text label="Anything about getting in" name="entryNote" required={false} hint="Pets, gate code, best times" />
            </Panel>
          </div>
          {repairs.length === 0 ? <p className="text-sm text-fg-3">No repairs reported.</p> : (
            <ul className="flex flex-col gap-2 text-sm">
              {repairs.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle p-3" data-testid="repair-row">
                  <span><span className="font-semibold">{r.title}</span><span className="block text-xs text-fg-3">{r.number} · reported {r.reported}</span></span>
                  <Pill tone={r.status === 'completed' ? 'success' : r.status === 'cancelled' ? 'neutral' : r.status === 'scheduled' ? 'info' : 'warning'}>
                    {r.status === 'completed' ? 'Fixed' : r.status === 'cancelled' ? 'Closed' : r.status === 'scheduled' ? `Booked for ${r.scheduled_on}` : r.status === 'assigned' ? 'Repair person found' : 'Received'}
                  </Pill>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      <PortalDocuments base={`/tenant/${slug}`} docs={docs} />
    </main>
  );
}
