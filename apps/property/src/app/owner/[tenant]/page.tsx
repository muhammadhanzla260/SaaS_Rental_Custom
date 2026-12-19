import Link from 'next/link';
import { notFound } from 'next/navigation';
import { P } from '@rental/property';
import { OWNER_UPLOAD_KINDS, OWNER_UPLOAD_LABELS, OWNER_UPLOAD_MAX, ownerOverview, ownerPayLinks, portalDocuments, portalFor, workspaceSettings } from '@rental/property/server';
import { PortalDocuments } from '../../[tenant]/portal-documents';
import { Card, CardHeader, EmptyState, Kpi, LinkButton, PageTitle, Pill } from '@rental/ui';
import { requireUser } from '@/server/context';
import { db } from '@/server/db';
import { appUrl, publicBrokerNotices } from '@rental/property/server';
import { TrecNotices } from '../../trec-notices';
import { Choose, Table, Text, usd } from '../../[tenant]/ui';
import { ActionForm } from '../../[tenant]/action-form';
import { FilePick } from '../../[tenant]/file-pick';
import { Panel } from '../../[tenant]/panel';
import { ownerDecideAction, ownerUploadAction } from './actions';

export const metadata = { title: 'My properties' };

export default async function OwnerPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const user = await requireUser(`/owner/${slug}`);
  const me = /^[a-z0-9-]{1,60}$/.test(slug) ? await portalFor(db, user.id, slug, 'owner') : null;
  if (!me) notFound();
  const { properties, payouts, statements, approvals, repairs, requests } = await ownerOverview(db, me.tenant_id, me.party_id);
  const [docs, payLinks, rules] = await Promise.all([portalDocuments(db, me.tenant_id, 'owner', me.party_id), ownerPayLinks(db, me.tenant_id, me.party_id), workspaceSettings(db, me.tenant_id)]);
  const refund = rules[P.reserveRefundNote.key] as string;
  const sum = (k: 'balance' | 'clearing') => properties.reduce((s, p) => s + Number(p[k]), 0);

  return (
    <main id="main" className="mx-auto flex w-full max-w-[900px] flex-col gap-5 px-4 py-6">
      <PageTitle title={`Hello, ${me.party_name.split(' ')[0]}`} sub={`Your properties managed by ${me.business}. To change anything, contact them.`} />
      {requests.length > 0 && (
        <Card className={requests.some((r) => r.status === 'requested') ? 'border-warning p-4' : 'p-4'} data-testid="owner-requests">
          <CardHeader title="Money to add" sub={`${me.business} keeps it for you in trust. It shows here by itself when it arrives.`} />
          {requests.map((r) => (
            <div key={r.id} className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-subtle pt-3">
              <p className="font-semibold">{usd(r.amount)} · {r.reason}<span className="block text-sm font-normal text-fg-3">{r.property}{r.reserve && refund && <> · <strong>{refund}</strong></>}</span></p>
              {r.status !== 'requested' ? <Pill tone={r.cleared ? 'success' : 'info'}>{r.cleared ? 'Paid' : 'Paid, clearing'}</Pill>
                : payLinks[r.id] ? <LinkButton href={new URL(payLinks[r.id]!).pathname} size="lg" data-testid="owner-pay">Pay {usd(r.amount)}</LinkButton> : null}
            </div>
          ))}
        </Card>
      )}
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
              <p className="font-semibold">{a.what} · {usd(a.amount)}<span className="block text-sm font-normal text-fg-3">{a.property}</span>
                {a.workOrderId && <Link href={`/owner/${slug}/repairs/${a.workOrderId}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-accent-text hover:underline" data-testid="see-repair">See the photos and details</Link>}</p>
              <ActionForm action={ownerDecideAction.bind(null, slug)} submit="Approve" hidden={{ id: a.id, decision: 'approved' }} className="flex flex-wrap items-end gap-2">
                <Text label="Note (optional)" name="note" required={false} />
              </ActionForm>
              <ActionForm action={ownerDecideAction.bind(null, slug)} submit="Decline" variant="secondary" hidden={{ id: a.id, decision: 'declined' }} confirm="Decline this repair?" />
            </div>
          ))}
        </Card>
      )}
      <Card className="p-4" data-testid="owner-repairs">
        <CardHeader title="Repairs" sub="Open one to see the photos, every step, and the proof it is fixed." />
        {repairs.length === 0 ? <EmptyState title="No repairs" /> : (
          <Table fit head={['Date', 'Property', 'Repair', 'Status']}>
            {repairs.map((r) => (
              <tr key={r.id}><td>{r.at}</td><td>{r.property}</td><td><Link href={`/owner/${slug}/repairs/${r.id}`} className="font-semibold text-accent-text hover:underline">{r.title}</Link>{r.cost && <span className="block text-xs text-fg-3">about {usd(r.cost)}</span>}</td>
                <td><Pill tone={r.waiting ? 'warning' : r.status === 'completed' ? 'success' : r.status === 'cancelled' ? 'neutral' : 'info'}>{r.waiting ? 'Needs your OK' : r.status === 'completed' ? 'Done' : r.status === 'cancelled' ? 'Cancelled' : r.status === 'open' ? 'Reported' : r.status === 'scheduled' ? 'Visit booked' : 'In progress'}</Pill></td></tr>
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
                <td><Pill tone={p.status === 'sent' ? 'success' : p.status === 'returned' ? 'warning' : 'info'}>{p.status === 'sent' ? 'Sent' : p.status === 'returned' ? 'Came back, will be sent again' : 'Approved'}</Pill></td></tr>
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
      <PortalDocuments base={`/owner/${slug}`} docs={docs} sub={`Shared with you by ${me.business}, and what you sent them.`} action={(
        <Panel label="Upload" title="Send photos or documents" sub={`${me.business} sees them right away. Photos are not put on a listing until they choose to.`} action={ownerUploadAction.bind(null, slug)} submit="Send" testId="owner-upload">
          <FilePick name="files" label="Photos or documents" button="Choose files" accept="application/pdf,image/*" multiple required hint={`Up to ${OWNER_UPLOAD_MAX}, PDF or photo.`} />
          <Choose label="What it is" name="kind" defaultValue={properties.length ? 'photo' : 'w9'}>
            {OWNER_UPLOAD_KINDS.map((k) => <option key={k} value={k}>{OWNER_UPLOAD_LABELS[k]}</option>)}
          </Choose>
          {properties.length > 0 && (
            <Choose label="Which home" name="propertyId" defaultValue={properties[0]!.id}>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name}, {p.line1}</option>)}
            </Choose>
          )}
          <Text label="Title (optional)" name="title" required={false} hint="Leave blank to use the file name." />
        </Panel>
      )} />
      <TrecNotices notices={await publicBrokerNotices(db, slug, appUrl())} />
    </main>
  );
}
