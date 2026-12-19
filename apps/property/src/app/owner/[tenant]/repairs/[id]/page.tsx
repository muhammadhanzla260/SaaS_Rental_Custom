import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ownerRepair, portalFor } from '@rental/property/server';
import { Card, CardHeader, Notice, PageTitle, Pill } from '@rental/ui';
import { requireUser } from '@/server/context';
import { db } from '@/server/db';
import { ActionForm } from '../../../../[tenant]/action-form';
import { PhotoGrid, RepairNews, RepairSteps } from '../../../../[tenant]/repair-view';
import { Text, usd } from '../../../../[tenant]/ui';
import { ownerDecideAction } from '../../actions';

export const metadata = { title: 'Repair' };

/** One repair for the owner: the problem, their decision when it is needed, every step, and the proof it is fixed. */
export default async function OwnerRepairPage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const user = await requireUser(`/owner/${slug}/repairs/${id}`);
  const me = /^[a-z0-9-]{1,60}$/.test(slug) ? await portalFor(db, user.id, slug, 'owner') : null;
  if (!me || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) notFound();
  const r = await ownerRepair(db, me.tenant_id, me.party_id, id);
  if (!r) notFound();
  const done = r.status === 'completed';
  const ask = r.approvals.find((a) => a.status === 'pending');
  const last = r.approvals[0];
  const href = (doc: string) => `/owner/${slug}/documents/${doc}`;
  const before = r.photos.filter((p) => !p.proof);
  const after = r.photos.filter((p) => p.proof);
  const when = (v: string) => new Date(v).toLocaleString('en-US', { timeZone: me.timezone, dateStyle: 'medium', timeStyle: 'short' });
  return (
    <main id="main" className="mx-auto flex w-full max-w-[640px] flex-col gap-5 px-4 py-5">
      <Link href={`/owner/${slug}`} className="flex min-h-11 items-center text-sm font-semibold text-accent-text">← My properties</Link>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <PageTitle title={r.title} sub={`${r.property} · ${r.number} · reported ${r.reported}${r.source === 'tenant' ? ' by the tenant' : ''}`} />
        {r.priority === 'emergency' && <Pill tone="danger">Urgent</Pill>}
      </div>

      {ask && (
        <Card className="flex flex-col gap-3 border-warning p-4" data-testid="owner-approve">
          <CardHeader title={`Approve ${usd(ask.amount)}?`} sub="Work starts only after you approve." />
          <ActionForm action={ownerDecideAction.bind(null, slug)} submit={`Approve ${usd(ask.amount)}`} size="lg" hidden={{ id: ask.id, decision: 'approved' }} className="flex flex-col gap-3 [&>div]:w-full [&>button]:w-full">
            <Text label="Note (optional)" name="note" required={false} />
          </ActionForm>
          <ActionForm action={ownerDecideAction.bind(null, slug)} submit="Decline" size="lg" variant="secondary" className="[&>button]:w-full" hidden={{ id: ask.id, decision: 'declined' }} confirm="Decline this repair?" />
        </Card>
      )}

      {after.length > 0 && (
        <Card className="flex flex-col gap-3 p-4" data-testid="proof-photos">
          <CardHeader title="Fixed: photos of the finished work" sub={r.doneNote ?? undefined} />
          <PhotoGrid photos={after} href={href} label="Finished work" />
        </Card>
      )}
      {before.length > 0 && (
        <Card className="flex flex-col gap-3 p-4" data-testid="problem-photos">
          <CardHeader title="The problem" sub={r.description ?? undefined} />
          <PhotoGrid photos={before} href={href} label="The problem" />
        </Card>
      )}

      {r.status === 'cancelled' ? <Notice>This job was closed{r.cancelReason ? `: ${r.cancelReason}` : ''}.</Notice> : (
        <Card className="flex flex-col gap-3 p-4">
          <CardHeader title="Where it stands" sub={r.cost ? `Expected cost ${usd(r.cost)}` : 'The cost is not known yet'} />
          <RepairSteps steps={[
            { label: 'Reported', done: true },
            last ? { label: last.status === 'declined' ? 'You declined the cost' : 'Your approval', done: last.status === 'approved', note: last.status === 'pending' ? 'Waiting for you' : last.decided }
              : { label: 'Cost checked', done: r.cost !== null, note: r.cost ? 'Your approval was not needed' : null },
            { label: 'Repair person found', done: r.sent || done },
            { label: 'Visit booked', done: done || r.status === 'scheduled', note: r.scheduledOn && !done ? `For ${r.scheduledOn}` : null },
            { label: 'Fixed', done, note: done ? `${r.doneOn}${r.confirmed === 'fixed' ? ' · the tenant confirmed it' : ''}` : null },
          ]} />
        </Card>
      )}
      <Card className="flex flex-col gap-3 p-4">
        <CardHeader title="History" />
        <RepairNews events={r.events} when={when} />
      </Card>
    </main>
  );
}
