import Link from 'next/link';
import { ArrowRight, Plus } from 'lucide-react';
import { label as statusLabel } from '@rental/cars';
import { carsDashboard, onlineBranches, type DashboardMove } from '@rental/cars/server';
import { format, money } from '@rental/kernel';
import { Card, CardHeader, Kpi, LinkButton, Pill } from '@/components/kit';
import { PageBody, Topbar } from '@/components/shell/app-shell';
import { getIntegrations, listTeam } from '@rental/db';
import { twoFactorEnabledFor } from '@rental/platform';
import { db } from '@/server/db';
import type { getTenantContext } from '@/server/context';
import { SetupItem } from './home-client';
import { HomeSwitch } from './home-switch';

type Ctx = Awaited<ReturnType<typeof getTenantContext>>;

/** Home for a car rental workspace: today at the counter, what needs someone, fleet and money. */
export async function CarHome({ slug, ctx, switcher = false }: { slug: string; ctx: Ctx; switcher?: boolean }) {
  const { tenant, user } = ctx;
  const d = await carsDashboard(db, tenant.id, { timezone: tenant.timezone, currency: tenant.currency });
  const fm = (n: number) => format(money(n, d.currency), tenant.locale);
  const time = (at: Date) => at.toLocaleTimeString(tenant.locale, { timeZone: tenant.timezone, hour: '2-digit', minute: '2-digit' });
  const [team, integrations, mfaOn, online] = await Promise.all([listTeam(db, tenant.id), getIntegrations(db, tenant.id), twoFactorEnabledFor(db, { userId: user.id }), onlineBranches(db, tenant.id)]);
  const manual = new Set(ctx.prefs.setupDone);
  const cars = d.fleet.available + d.fleet.offRoad;
  // "Get ready to take bookings" (DR-27): each row says what to do, links there, and ticks itself when it can.
  const checklist = [
    { id: 'cars.fleet', title: 'Add your cars', text: 'Make, model and plate is enough to start. VIN and insurance can follow.', auto: cars > 0, cta: 'Add a car', href: `/${slug}/fleet` },
    { id: 'cars.prices', title: 'Check your prices', text: 'Daily, weekly and monthly rates per class, set from your country. Change any of them.', auto: false, cta: 'Review rates', href: `/${slug}/fleet/rates` },
    { id: 'cars.brand', title: 'Add your logo and colour', text: 'Shown on booking emails, the customer page and invoices.', auto: !!tenant.logoFileId, cta: 'Add logo', href: `/${slug}/settings/workspace?tab=brand` },
    { id: 'cars.team', title: 'Invite your staff', text: 'Counter staff, a manager and an accountant, each with their own login.', auto: team.members.length > 1 || team.invites.length > 0, cta: 'Invite', href: `/${slug}/settings/team` },
    { id: 'cars.payments', title: 'Connect card payments and email', text: 'Take card deposits online and send emails from your own address. Optional.', auto: !!integrations.orgPayments?.hasSecret, cta: 'Connect', href: `/${slug}/settings/messaging` },
    { id: 'cars.mfa', title: 'Turn on two-step verification', text: 'A code from your phone when you sign in. Protects bookings, money and customer IDs.', auto: mfaOn, cta: 'Turn on', href: `/account/security?next=${encodeURIComponent(`/${slug}`)}` },
    { id: 'cars.online', title: 'Open your online booking page', text: 'Customers pick dates and a car and book themselves. Share the link on your website and WhatsApp.', auto: online.length > 0, cta: 'Set up', href: `/${slug}/settings/cars` },
    { id: 'cars.first', title: 'Take a test booking', text: 'Try the counter: a customer, a car, a deposit. Cancel it afterwards.', auto: false, cta: 'New booking', href: `/${slug}/reservations/new` },
  ].map((i) => ({ ...i, done: i.auto || manual.has(i.id) }));
  const ready = checklist.filter((i) => i.done).length;
  const showChecklist = ctx.canManageSettings && ready < checklist.length;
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
        {switcher && <HomeSwitch slug={slug} current="cars" />}
        {!tenant.onboardedAt && ctx.canManageSettings && (
          <Link href={`/onboarding/${slug}`} className="anim-rise mb-5 flex items-center justify-between gap-3 rounded-[var(--radius-card)] border border-accent/30 bg-accent-soft/40 px-5 py-4 text-sm">
            <span><strong className="text-fg">Finish setting up {tenant.name}.</strong> <span className="text-fg-2">Pick up where you left off.</span></span>
            <ArrowRight className="size-4 text-accent-text" />
          </Link>
        )}
        <h1 className="anim-rise mb-6 font-display text-[28px] font-extrabold tracking-tight sm:text-[36px]">Good {greeting(tenant.timezone)}, {user.name.split(' ')[0]}</h1>

        {showChecklist && (
          <section className="mb-6" data-testid="car-checklist" aria-labelledby="getready">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 id="getready" className="text-lg font-bold text-fg">Get ready to take bookings</h2>
                <p className="text-sm text-fg-2">{ready} of {checklist.length} done. Tick a row yourself when it is done.</p>
              </div>
              <div className="h-2 w-40 overflow-hidden rounded-full bg-subtle" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={checklist.length} aria-valuenow={ready}>
                <span className="block h-full rounded-full bg-success" style={{ width: `${Math.round((ready / checklist.length) * 100)}%` }} />
              </div>
            </div>
            <ol className="flex flex-col gap-2">
              {checklist.map((i, n) => (
                <SetupItem key={i.id} slug={slug} id={i.id} title={i.title} text={i.text} done={i.done} auto={i.auto} cta={i.cta} href={i.href} editable={!i.auto} delay={n * 40} />
              ))}
            </ol>
          </section>
        )}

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
