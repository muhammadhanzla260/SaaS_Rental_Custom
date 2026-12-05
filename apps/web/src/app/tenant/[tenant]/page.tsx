import { notFound } from 'next/navigation';
import { portalDocuments, portalFor, tenantOverview } from '@rental/property/server';
import { PortalDocuments } from '../../[tenant]/property/portal-documents';
import { Card, CardHeader, EmptyState, Kpi, Notice, PageTitle, Pill } from '@/components/kit/core';
import { requireUser } from '@/server/context';
import { db } from '@/server/db';
import { Table, usd } from '../../[tenant]/property/ui';

export const metadata = { title: 'My rent' };

const METHOD: Record<string, string> = { ach: 'Online', check: 'Check', money_order: 'Money order', cashiers_check: "Cashier's check", transfer_in: 'Bank transfer' };
const STATUS = { pending: ['warning', 'Clearing'], cleared: ['success', 'Received'], returned: ['danger', 'Bounced'] } as const;

export default async function TenantPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const user = await requireUser(`/tenant/${slug}`);
  const me = /^[a-z0-9-]{1,60}$/.test(slug) ? await portalFor(db, user.id, slug, 'tenant') : null;
  if (!me) notFound();
  const { leases, charges, payments, deposits } = await tenantOverview(db, me.tenant_id, me.party_id);
  const docs = await portalDocuments(db, me.tenant_id, 'tenant', me.party_id);
  const sum = (k: 'owed' | 'deposit') => leases.reduce((s, l) => s + Number(l[k]), 0);

  return (
    <main id="main" className="mx-auto flex w-full max-w-[760px] flex-col gap-5 px-4 py-6">
      <PageTitle title={`Hello, ${me.party_name.split(' ')[0]}`} sub={leases.map((l) => `${l.property}, ${l.line1} · ${usd(l.rent)} a month`).join(' · ') || me.business} />
      <div className="grid grid-cols-2 gap-3">
        <Kpi label="You owe" value={usd(sum('owed'))} sub={sum('owed') > 0 ? 'Billed and not yet paid' : 'Nothing due'} />
        <Kpi label="Deposit held" value={usd(sum('deposit'))} sub="Settled when you move out" />
      </div>
      <Notice>Online payment is not available yet. Pay {me.business} by check or bank transfer; it appears here once they record it.</Notice>
      {deposits.map((d, i) => (
        <Card key={i} className="p-4">
          <CardHeader title="Your deposit after moving out" sub={`Moved out ${d.movedOut}`} />
          {d.lines.map((l, j) => <p key={j} className="text-sm">{l.description}: <span className="mono">{usd(l.amountMinor)}</span></p>)}
          <p className="mt-1 text-sm font-semibold">Held {usd(d.held)} · kept {usd(d.applied)} · refunded to you {usd(d.refund)}</p>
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
              <tr key={i}><td>{c.due}</td><td>{c.code === 'deposit' ? 'Security deposit' : c.code === 'late_fee' ? 'Late fee' : 'Rent'}</td><td className="mono">{usd(c.amount)}</td><td className="mono">{usd(c.paid)}</td></tr>
            ))}
          </Table>
        )}
      </Card>
      <PortalDocuments base={`/tenant/${slug}`} docs={docs} />
    </main>
  );
}
