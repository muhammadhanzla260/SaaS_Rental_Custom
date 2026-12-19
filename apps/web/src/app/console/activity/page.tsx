import Link from 'next/link';
import { listPlatformOrgs, platformActivityOrgs } from '@rental/db';
import { Avatar, Card, FilterChips, Kpi, PageTitle, Pill } from '@rental/ui';
import { PageBody, Topbar } from '@rental/ui/shell';
import { parseRange, RANGES, sinceFor, type RangeKey } from '@/lib/activity-text';
import { timeAgo } from '@/lib/audit-text';
import { fileUrl } from '@/lib/urls';
import { requirePlatformAdmin } from '@/server/context';
import { db } from '@/server/db';

export const metadata = { title: 'Activity' };

const RANGE_LABEL: Record<RangeKey, string> = { '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days' };

export default async function ConsoleActivityPage({ searchParams }: { searchParams: Promise<{ range?: string; q?: string }> }) {
  const { user } = await requirePlatformAdmin();
  const sp = await searchParams;
  const range = parseRange(sp.range);
  const q = (sp.q ?? '').trim().toLowerCase();
  const [orgs, stats] = await Promise.all([listPlatformOrgs(db, user.id), platformActivityOrgs(db, user.id, sinceFor(range))]);
  const byId = new Map(stats.map((s) => [s.tenantId, s]));
  const rows = orgs
    .filter((o) => o.status !== 'closed')
    .filter((o) => !q || o.name.toLowerCase().includes(q) || o.slug.includes(q) || (o.ownerEmail ?? '').toLowerCase().includes(q))
    .map((o) => ({ org: o, s: byId.get(o.id) }))
    // Busiest first, then the rest by name.
    .sort((a, b) => (b.s?.lastAt?.getTime() ?? 0) - (a.s?.lastAt?.getTime() ?? 0) || a.org.name.localeCompare(b.org.name));
  const total = {
    active: stats.filter((s) => s.events > 0).length,
    people: stats.reduce((n, s) => n + s.people, 0),
    events: stats.reduce((n, s) => n + s.events, 0),
    issues: stats.reduce((n, s) => n + s.issues, 0),
  };
  const href = (r: RangeKey) => `/console/activity?range=${r}${q ? `&q=${encodeURIComponent(q)}` : ''}`;

  return (
    <>
      <Topbar crumbs={[{ label: 'Platform', href: '/console' }, { label: 'Activity' }]} />
      <PageBody wide>
        <PageTitle
          title="Activity"
          sub="What every organization and every person in it did: pages, clicks, actions, messages they saw, sign-ins, errors, data changes and emails. A browser left open by itself is not counted. Pick an organization."
        />
        <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi label="Active organizations" value={total.active} sub={RANGE_LABEL[range]} />
          <Kpi label="People active" value={total.people} tone="info" />
          <Kpi label="Logged activity" value={total.events.toLocaleString('en-US')} />
          <Kpi label="Problems" value={total.issues.toLocaleString('en-US')} tone={total.issues ? 'warning' : 'success'} sub="Failed actions, errors, rejected sign-ins" />
        </div>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <FilterChips label="Time" value={range} chips={(Object.keys(RANGES) as RangeKey[]).map((r) => ({ value: r, label: r, href: href(r) }))} />
          <form action="/console/activity" className="flex flex-1 justify-end">
            <input type="hidden" name="range" value={range} />
            <input
              name="q"
              defaultValue={sp.q ?? ''}
              placeholder="Find an organization"
              aria-label="Find an organization"
              className="h-9 w-full max-w-xs rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-fg placeholder:text-fg-3"
            />
          </form>
        </div>
        <Card className="overflow-hidden">
          <ul className="divide-y divide-subtle">
            {rows.length === 0 && <li className="px-5 py-12 text-center text-sm text-fg-2">No organizations match.</li>}
            {rows.map(({ org: o, s }) => (
              <li key={o.id}>
                <Link href={`/console/activity/${o.id}?range=${range}`} className="flex flex-col gap-3 px-4 py-3.5 hover:bg-surface-2 sm:flex-row sm:items-center sm:gap-4 sm:px-5">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <Avatar name={o.name} src={fileUrl(o.id, o.logoFileId)} color={o.brandColor} round={false} size={36} />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-fg">{o.name}</p>
                      <p className="truncate text-xs text-fg-2">{o.slug} · {o.ownerName ?? o.ownerEmail ?? 'no owner yet'} · {o.users} {o.users === 1 ? 'person' : 'people'}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-fg-2 sm:justify-end">
                    {s ? (
                      <>
                        <span><b className="tnum text-fg">{s.people}</b> active</span>
                        <span><b className="tnum text-fg">{s.events.toLocaleString('en-US')}</b> logged</span>
                        {s.issues > 0 ? <Pill tone={s.errors ? 'danger' : 'warning'}>{s.issues} problem{s.issues === 1 ? '' : 's'}</Pill> : <Pill tone="success">Smooth</Pill>}
                        <span className="w-24 text-right">{s.lastAt ? timeAgo(s.lastAt) : ''}</span>
                      </>
                    ) : (
                      <span className="text-fg-3">No activity · {RANGE_LABEL[range].toLowerCase()}</span>
                    )}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      </PageBody>
    </>
  );
}
