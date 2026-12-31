import Link from 'next/link';
import { listConsoleOrgs, type ConsoleOrg } from '@rental/platform';
import { Avatar, Card, Kpi, PageTitle, Pill, type Tone } from '@rental/ui';
import { PageBody, Topbar } from '@rental/ui/shell';
import { requirePlatformAdmin } from '@/server/context';
import { db } from '@/server/db';

export const metadata = { title: 'Organizations' };

const STATUS: Record<ConsoleOrg['status'], { label: string; tone: Tone }> = {
  active: { label: 'Active', tone: 'success' },
  trial: { label: 'Trial', tone: 'info' },
  past_due: { label: 'Past due', tone: 'warning' },
  suspended: { label: 'Suspended', tone: 'danger' },
  closed: { label: 'Closed', tone: 'neutral' },
};
const monthYear = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

/** Every property management workspace in the property database, read-only, with a way into its logs. */
export default async function ConsolePage() {
  const { user } = await requirePlatformAdmin();
  const orgs = await listConsoleOrgs(db, user.id);
  const count = (s: ConsoleOrg['status']) => orgs.filter((o) => o.status === s).length;

  return (
    <>
      <Topbar crumbs={[{ label: 'Property console', href: '/console' }, { label: 'Organizations' }]} />
      <PageBody wide>
        <PageTitle title="Organizations" sub="Every property management business on Rent Hatch Property. Open one to see what its people did, or read its audit log." />
        <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
          <Kpi label="Organizations" value={orgs.length} sub="In the property app" />
          <Kpi label="Active" value={count('active')} tone="success" />
          <Kpi label="On trial" value={count('trial')} tone="info" />
          <Kpi label="Needs attention" value={count('past_due') + count('suspended')} tone="warning" sub="Past due or suspended" />
        </div>
        <Card className="overflow-hidden">
          <ul className="divide-y divide-subtle" data-testid="console-orgs">
            {orgs.length === 0 && <li className="px-5 py-12 text-center text-sm text-fg-2">No property organizations yet.</li>}
            {orgs.map((o) => (
              <li key={o.id} className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:gap-4 sm:px-5">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <Avatar name={o.name} color={o.brandColor} round={false} size={38} />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-fg">{o.name}</p>
                    <p className="truncate text-xs text-fg-2">
                      <span className="mono">{o.slug}</span> · {o.ownerName ?? o.ownerEmail ?? 'no owner yet'}{o.ownerPending ? ' (invited)' : ''} · {o.users} {o.users === 1 ? 'person' : 'people'} · since {monthYear(o.createdAt)}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                  <Pill tone={STATUS[o.status].tone}>{STATUS[o.status].label}</Pill>
                  <Link href={`/console/activity/${o.id}`} className="font-semibold text-accent-text hover:underline">Activity</Link>
                  <Link href={`/console/audit?org=${o.id}`} className="font-semibold text-accent-text hover:underline">Audit log</Link>
                </div>
              </li>
            ))}
          </ul>
        </Card>
        <p className="mt-3 text-xs text-fg-2">Event rental organizations are in the events console (app.renthatch.org/console).</p>
      </PageBody>
    </>
  );
}
