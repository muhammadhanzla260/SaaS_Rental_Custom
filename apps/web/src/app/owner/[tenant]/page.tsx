import { notFound } from 'next/navigation';
import { ownerOverview, portalDocuments, portalFor } from '@rental/property/server';
import { PortalDocuments } from '../../[tenant]/property/portal-documents';
import { Card, CardHeader, EmptyState, Kpi, PageTitle, Pill } from '@/components/kit/core';
import { requireUser } from '@/server/context';
import { db } from '@/server/db';
import { Table, Text, usd } from '../../[tenant]/property/ui';
import { ActionForm } from '../../[tenant]/property/action-form';
import { ownerDecideAction } from './actions';

export const metadata = { title: 'My properties' };

export default async function OwnerPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const user = await requireUser(`/owner/${slug}`);
  const me = /^[a-z0-9-]{1,60}$/.test(slug) ? await portalFor(db, user.id, slug, 'owner') : null;
  if (!me) notFound();
  const { properties, payouts, statements, approvals, repairs, requests } = await ownerOverview(db, me.tenant_id, me.party_id);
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
      {approvals.length > 0 && (
        <Card className="border-warning p-4" data-testid="owner-approvals">
          <CardHeader title="Repairs waiting for your approval" sub="Your manager needs your answer before the work goes ahead." />
          {approvals.map((a) => (
            <div key={a.id} className="mt-3 flex flex-col gap-2 border-t border-subtle pt-3">
              <p className="font-semibold">{a.what} · {usd(a.amount)}<span className="block text-sm font-normal text-fg-3">{a.property}</span></p>
              <ActionForm action={ownerDecideAction.bind(null, slug)} submit="Approve" hidden={{ id: a.id, decision: 'approved' }} className="flex flex-wrap items-end gap-2">
                <Text label="Note (optional)" name="note" required={false} />
              </ActionForm>
              <ActionForm action={ownerDecideAction.bind(null, slug)} submit="Decline" variant="secondary" hidden={{ id: a.id, decision: 'declined' }} confirm="Decline this repair?" />
            </div>
          ))}
        </Card>
      )}
      {requests.some((r) => r.status === 'requested') && (
        <Card className="p-4" data-testid="owner-requests">
          <CardHeader title="Money requested" sub="Please send it to your manager's trust account." />
          <Table fit head={['Property', 'For', 'Amount']}>
            {requests.filter((r) => r.status === 'requested').map((r) => <tr key={r.id}><td>{r.property}</td><td>{r.reason}</td><td className="mono">{usd(r.amount)}</td></tr>)}
          </Table>
        </Card>
      )}
      <Card className="p-4" data-testid="owner-repairs">
        <CardHeader title="Repairs" />
        {repairs.length === 0 ? <EmptyState title="No repairs" /> : (
          <Table fit head={['Date', 'Property', 'Repair', 'Status']}>
            {repairs.map((r) => (
              <tr key={r.id}><td>{r.at}</td><td>{r.property}</td><td>{r.title}{r.cost && <span className="block text-xs text-fg-3">about {usd(r.cost)}</span>}</td>
                <td><Pill tone={r.status === 'completed' ? 'success' : r.status === 'cancelled' ? 'neutral' : 'info'}>{r.status === 'completed' ? 'Done' : r.status === 'cancelled' ? 'Cancelled' : r.status === 'open' ? 'Reported' : 'In progress'}</Pill></td></tr>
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
            <a href={`/owner/${slug}/statements/${s.id}`} target="_blank" rel="noopener" className="text-sm font-semibold text-accent-text hover:underline" data-testid="statement-pdf">Download PDF</a>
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
