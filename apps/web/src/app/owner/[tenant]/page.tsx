import { notFound } from 'next/navigation';
import { ownerOverview, portalDocuments, portalFor } from '@rental/property/server';
import { PortalDocuments } from '../../[tenant]/property/portal-documents';
import { Card, CardHeader, EmptyState, Kpi, PageTitle, Pill } from '@/components/kit/core';
import { requireUser } from '@/server/context';
import { db } from '@/server/db';
import { Table, usd } from '../../[tenant]/property/ui';

export const metadata = { title: 'My properties' };

export default async function OwnerPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const user = await requireUser(`/owner/${slug}`);
  const me = /^[a-z0-9-]{1,60}$/.test(slug) ? await portalFor(db, user.id, slug, 'owner') : null;
  if (!me) notFound();
  const { properties, payouts, statements } = await ownerOverview(db, me.tenant_id, me.party_id);
  const docs = await portalDocuments(db, me.tenant_id, 'owner', me.party_id);
  const sum = (k: 'balance' | 'clearing') => properties.reduce((s, p) => s + Number(p[k]), 0);

  return (
    <main id="main" className="mx-auto flex w-full max-w-[900px] flex-col gap-5 px-4 py-6">
      <PageTitle title={`Hello, ${me.party_name.split(' ')[0]}`} sub={`Your properties managed by ${me.business}. To change anything, contact them.`} />
      <div className="grid grid-cols-2 gap-3">
        <Kpi label="Held for you" value={usd(sum('balance'))} sub="Includes your repair reserve" />
        <Kpi label="Still clearing" value={usd(sum('clearing'))} sub="Cannot be paid out yet" />
      </div>
      <Card className="p-0">
        {properties.length === 0 ? <EmptyState title="No properties yet" /> : (
          <Table fit head={['Property', 'Held for you', 'Still clearing']}>
            {properties.map((p) => (
              <tr key={p.id}><td>{p.name}<span className="block text-fg-3">{p.line1}, {p.city}</span></td><td className="mono">{usd(p.balance)}</td><td className="mono">{usd(p.clearing)}</td></tr>
            ))}
          </Table>
        )}
      </Card>
      <Card className="p-4">
        <CardHeader title="Payments to you" />
        {payouts.length === 0 ? <EmptyState title="No payments yet" /> : (
          <Table fit head={['Date', 'Property', 'Amount', 'Status']}>
            {payouts.map((p, i) => (
              <tr key={i}><td>{p.date}</td><td>{p.property}</td><td className="mono">{usd(p.amount)}</td>
                <td><Pill tone={p.status === 'sent' ? 'success' : 'info'}>{p.status === 'sent' ? 'Sent' : 'Approved'}</Pill></td></tr>
            ))}
          </Table>
        )}
      </Card>
      <Card className="p-4">
        <CardHeader title="Monthly statements" />
        {statements.length === 0 ? <EmptyState title="No statements yet" sub="They appear after each month is closed." /> : statements.map((s) => (
          <details key={s.id} className="border-t border-subtle py-2">
            <summary className="cursor-pointer text-sm font-semibold">{s.period} · balance {usd(s.ending)}</summary>
            <p className="py-2 text-sm text-fg-2">
              Brought forward {usd(s.beginning)} · rent {usd(s.receipts)} · fees {usd(s.fees)} · paid to you {usd(s.payouts)} · other {usd(s.other)}
            </p>
            <Table fit head={['Date', 'Property', 'What', 'Amount']}>
              {s.lines.map((l, i) => <tr key={i}><td>{l.date}</td><td>{l.property}</td><td>{l.what}</td><td className="mono">{usd(l.amount)}</td></tr>)}
            </Table>
          </details>
        ))}
      </Card>
      <PortalDocuments base={`/owner/${slug}`} docs={docs} />
    </main>
  );
}
