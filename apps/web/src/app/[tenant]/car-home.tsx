import Link from 'next/link';
import { ArrowRight, Plus } from 'lucide-react';
import { label as statusLabel } from '@rental/cars';
import { carsDashboard, type DashboardMove } from '@rental/cars/server';
import { format, money } from '@rental/kernel';
import { Card, CardHeader, Kpi, LinkButton, Pill } from '@/components/kit';
import { PageBody, Topbar } from '@/components/shell/app-shell';
import { db } from '@/server/db';
import type { getTenantContext } from '@/server/context';

type Ctx = Awaited<ReturnType<typeof getTenantContext>>;

/** Home for a car rental workspace: today at the counter, what needs someone, fleet and money. */
export async function CarHome({ slug, ctx }: { slug: string; ctx: Ctx }) {
  const { tenant, user } = ctx;
  const d = await carsDashboard(db, tenant.id, { timezone: tenant.timezone, currency: tenant.currency });
  const fm = (n: number) => format(money(n, d.currency), tenant.locale);
  const time = (at: Date) => at.toLocaleTimeString(tenant.locale, { timeZone: tenant.timezone, hour: '2-digit', minute: '2-digit' });
  const rentable = d.fleet.available;
  const busyPct = rentable ? Math.round((Math.min(d.fleet.busy, rentable) / rentable) * 100) : 0;
  const attention = [
    d.held > 0 && { text: `${d.held} held booking${d.held === 1 ? '' : 's'} to confirm`, href: `/${slug}/reservations`, tone: 'info' as const },
    d.pendingApproval > 0 && { text: `${d.pendingApproval} waiting for a manager's approval`, href: `/${slug}/approvals`, tone: 'warning' as const },
    d.dueCount > 0 && { text: `${fm(d.dueWeek)} still to collect on ${d.dueCount} booking${d.dueCount === 1 ? '' : 's'} picked up this week`, href: `/${slug}/reservations`, tone: 'warning' as const },
    d.depositsToRelease.count > 0 && { text: `${d.depositsToRelease.count} deposit${d.depositsToRelease.count === 1 ? '' : 's'} ready to release (${fm(d.depositsToRelease.amount)})`, href: `/${slug}/reservations`, tone: 'info' as const },
    d.expiringDocuments > 0 && { text: `${d.expiringDocuments} car${d.expiringDocuments === 1 ? '' : 's'} with registration or insurance expiring within 30 days`, href: `/${slug}/fleet`, tone: 'danger' as const },
  ].filter(Boolean) as { text: string; href: string; tone: 'info' | 'warning' | 'danger' }[];

  return (
    <>
      <Topbar
        crumbs={[{ label: tenant.name, href: `/${slug}` }, { label: 'Home' }]}
        actions={ctx.can('orders.create') ? <LinkButton href={`/${slug}/reservations/new`} icon={<Plus className="size-4" />}><span className="max-sm:hidden">New booking</span><span className="sm:hidden">New</span></LinkButton> : undefined}
      />
      <PageBody wide>
        {!tenant.onboardedAt && ctx.canManageSettings && (
          <Link href={`/onboarding/${slug}`} className="anim-rise mb-5 flex items-center justify-between gap-3 rounded-[var(--radius-card)] border border-accent/30 bg-accent-soft/40 px-5 py-4 text-sm">
            <span><strong className="text-fg">Finish setting up {tenant.name}.</strong> <span className="text-fg-2">Pick up where you left off.</span></span>
            <ArrowRight className="size-4 text-accent-text" />
          </Link>
        )}
        <h1 className="anim-rise mb-6 font-display text-[28px] font-extrabold tracking-tight sm:text-[36px]">Good {greeting(tenant.timezone)}, {user.name.split(' ')[0]}</h1>

        <section className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="car-kpis">
          <Kpi label="Pick-ups today" value={d.pickups.length} sub={`${d.weekPickups} in the next 7 days`} tone="info" />
          <Kpi label="Returns today" value={d.returns.length} sub={`${d.onRent} car${d.onRent === 1 ? '' : 's'} on rent`} />
          <Kpi label="Fleet in use now" value={`${busyPct}%`} sub={`${d.fleet.busy} of ${rentable} rentable${d.fleet.offRoad ? ` · ${d.fleet.offRoad} off the road` : ''}`} tone={busyPct >= 85 ? 'warning' : undefined} />
          <Kpi label="Booked, last 7 days" value={fm(d.booked7d)} sub="confirmed bookings" tone="success" />
        </section>

        {attention.length > 0 && (
          <Card className="mb-6 flex flex-col gap-2 p-5" data-testid="car-attention">
            <CardHeader title="Needs attention" />
            <ul className="flex flex-col gap-1.5">
              {attention.map((a) => (
                <li key={a.text}>
                  <Link href={a.href} className="group flex items-center justify-between gap-3 rounded-[var(--radius-control)] px-2 py-1.5 text-sm hover:bg-sunken">
                    <span className="flex items-center gap-2"><Pill tone={a.tone}>{a.tone === 'danger' ? 'Urgent' : a.tone === 'warning' ? 'Action' : 'To do'}</Pill>{a.text}</span>
                    <ArrowRight className="size-4 text-fg-3 group-hover:text-accent-text" />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}

        <div className="grid gap-5 lg:grid-cols-2">
          <Moves title="Pick-ups today" empty="No pick-ups today." moves={d.pickups} slug={slug} time={time} fm={fm} testId="pickups" />
          <Moves title="Returns today" empty="No returns today." moves={d.returns} slug={slug} time={time} fm={fm} testId="returns" />
        </div>
      </PageBody>
    </>
  );
}

function Moves({ title, empty, moves, slug, time, fm, testId }: { title: string; empty: string; moves: DashboardMove[]; slug: string; time: (d: Date) => string; fm: (n: number) => string; testId: string }) {
  return (
    <Card className="flex flex-col gap-3 p-5" data-testid={testId}>
      <CardHeader title={title} />
      {moves.length === 0 ? (
        <p className="text-sm text-fg-2">{empty}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-subtle">
          {moves.map((m) => (
            <li key={m.id}>
              <Link href={`/${slug}/reservations/${m.id}`} className="flex items-center justify-between gap-3 py-2.5 text-sm hover:text-accent-text">
                <span className="flex min-w-0 items-center gap-3">
                  <span className="mono w-12 shrink-0 font-semibold">{time(m.at)}</span>
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-fg">{m.customer}</span>
                    <span className="block truncate text-[12px] text-fg-2"><span className="mono">{m.number}</span> · {m.className}{m.vehicle ? ` · ${m.vehicle}` : ' · no car assigned yet'} · {m.branch}</span>
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <Pill tone={m.status === 'ready' ? 'success' : m.status === 'on_rent' ? 'info' : 'neutral'}>{statusLabel(m.status as never)}</Pill>
                  {m.balance > 0 && <span className="mono text-[12px] text-warning-fg">{fm(m.balance)} due</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function greeting(timeZone: string) {
  const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
}
