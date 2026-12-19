import Link from 'next/link';
import { notFound } from 'next/navigation';
import { portalFor, tenantRepair } from '@rental/property/server';
import { Card, CardHeader, Notice, PageTitle } from '@rental/ui';
import { requireUser } from '@/server/context';
import { db } from '@/server/db';
import { ActionForm } from '../../../../[tenant]/action-form';
import { Panel } from '../../../../[tenant]/panel';
import { RepairNews, RepairSteps } from '../../../../[tenant]/repair-view';
import { Text } from '../../../../[tenant]/ui';
import { confirmRepairAction } from '../../actions';

export const metadata = { title: 'My repair' };

export default async function TenantRepairPage({ params, searchParams }: { params: Promise<{ tenant: string; id: string }>; searchParams: Promise<{ sent?: string }> }) {
  const { tenant: slug, id } = await params;
  const user = await requireUser(`/tenant/${slug}/repairs/${id}`);
  const me = /^[a-z0-9-]{1,60}$/.test(slug) ? await portalFor(db, user.id, slug, 'tenant') : null;
  if (!me || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) notFound();
  const r = await tenantRepair(db, me.tenant_id, me.party_id, id);
  if (!r) notFound();
  const done = r.status === 'completed';
  const sent = ['assigned', 'scheduled'].includes(r.status) || done;
  const when = (v: string) => new Date(v).toLocaleString('en-US', { timeZone: me.timezone, dateStyle: 'medium', timeStyle: 'short' });
  return (
    <main id="main" className="mx-auto flex w-full max-w-[560px] flex-col gap-5 px-4 py-5">
      <Link href={`/tenant/${slug}`} className="flex min-h-11 items-center text-sm font-semibold text-accent-text">← My home</Link>
      {(await searchParams).sent && <Notice kind="success"><span data-testid="repair-sent">Sent. {me.business} has your report and your photos. We email you at each step.</span></Notice>}
      <PageTitle title={r.title} sub={`${r.number} · reported ${r.reported}`} />
      {r.status === 'cancelled' ? <Notice>This was closed{r.cancel_reason ? `: ${r.cancel_reason}` : ''}.</Notice> : (
        <Card className="p-4">
          <RepairSteps steps={[
            { label: 'Report received', done: true },
            { label: `Checked by ${me.business}`, done: r.checked || sent },
            { label: 'Repair person found', done: sent },
            { label: 'Visit booked', done: done || r.status === 'scheduled', note: r.scheduled_on && !done ? `For ${r.scheduled_on}` : null },
            { label: 'Fixed', done },
          ]} />
        </Card>
      )}
      {done && !r.confirmed && (
        <Card className="flex flex-col gap-3 p-4" data-testid="confirm-repair">
          <CardHeader title="Is it fixed?" sub="Tell us, so we can close it or send someone back." />
          <div className="flex flex-wrap gap-2">
            <ActionForm action={confirmRepairAction.bind(null, slug)} submit="Yes, it's fixed" size="lg" hidden={{ id: r.id, fixed: 'yes' }} testId="repair-fixed" />
            <Panel label="No, still a problem" title="Still not fixed" sub="Tell us what is still wrong. We will send someone back." action={confirmRepairAction.bind(null, slug)} submit="Send" hidden={{ id: r.id, fixed: 'no' }} variant="secondary" plus={false} testId="repair-not-fixed">
              <Text label="What is still wrong?" name="feedback" />
            </Panel>
          </div>
        </Card>
      )}
      <Card className="flex flex-col gap-3 p-4">
        <CardHeader title="News" />
        {r.description && <p className="whitespace-pre-line text-sm text-fg-2">You wrote: {r.description}</p>}
        <RepairNews events={r.events} when={when} />
      </Card>
    </main>
  );
}
