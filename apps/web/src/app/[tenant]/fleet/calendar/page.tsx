import Link from 'next/link';
import { notFound } from 'next/navigation';
import { utcToWallTime } from '@rental/core';
import { classCalendar, listClasses } from '@rental/cars/server';
import { Card, PageTitle } from '@rental/ui';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';

export const metadata = { title: 'Fleet calendar' };

const DAYS = 14;

export default async function FleetCalendarPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ from?: string }> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await pageContext(slug, 'orders.view');
  if (!ctx.tenant.verticals.includes('cars')) notFound();
  const tz = ctx.tenant.timezone;
  const today = utcToWallTime(new Date(), tz).date;
  const fromDate = /^\d{4}-\d{2}-\d{2}$/.test(sp.from ?? '') ? sp.from! : today;
  const from = new Date(`${fromDate}T12:00:00Z`);
  const shift = (n: number) => new Date(from.getTime() + n * 86_400_000).toISOString().slice(0, 10);
  const [classes, grid] = await Promise.all([listClasses(db, ctx.tenant.id), classCalendar(db, ctx.tenant.id, { from, days: DAYS, timezone: tz })]);
  const dayLabels = Array.from({ length: DAYS }, (_, i) => {
    const d = new Date(from.getTime() + i * 86_400_000);
    return { key: shift(i), dow: d.toLocaleDateString(ctx.tenant.locale, { weekday: 'short', timeZone: 'UTC' }), day: d.toLocaleDateString(ctx.tenant.locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }), today: shift(i) === today };
  });
  return (
    <main id="main" className="mx-auto flex w-full max-w-[1300px] flex-col gap-5 px-[var(--gutter)] py-6">
      <PageTitle
        title="Fleet calendar"
        sub="Cars held out of cars available, per class and day. Holds include the turnaround after each return."
        actions={
          <div className="flex gap-3 text-sm font-semibold">
            <Link href={`/${slug}/fleet/calendar?from=${shift(-DAYS)}`} className="text-accent-text hover:underline">← Earlier</Link>
            <Link href={`/${slug}/fleet/calendar`} className="text-accent-text hover:underline">Today</Link>
            <Link href={`/${slug}/fleet/calendar?from=${shift(DAYS)}`} className="text-accent-text hover:underline">Later →</Link>
          </div>
        }
      />
      <Card className="overflow-x-auto">
        <table className="w-full min-w-[900px] border-collapse text-sm" data-testid="fleet-calendar">
          <thead>
            <tr>
              <th scope="col" className="sticky start-0 z-10 bg-surface px-3 py-2 text-start text-[12px] uppercase tracking-wide text-fg-2">Class</th>
              {dayLabels.map((d) => (
                <th key={d.key} scope="col" className={`px-1 py-2 text-center text-[12px] ${d.today ? 'text-accent-text' : 'text-fg-2'}`}>
                  <span className="block font-semibold">{d.dow}</span>
                  <span className="block font-normal">{d.day}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {classes.filter((c) => c.active).map((c) => {
              const row = grid.get(c.id);
              const cap = row?.capacity ?? 0;
              return (
                <tr key={c.id} className="border-t border-subtle">
                  <th scope="row" className="sticky start-0 z-10 whitespace-nowrap bg-surface px-3 py-2 text-start font-semibold text-fg">
                    {c.name} <span className="ms-1 text-[12px] font-normal text-fg-3">{cap} car{cap === 1 ? '' : 's'}</span>
                  </th>
                  {dayLabels.map((d, i) => {
                    const held = row?.held[i] ?? 0;
                    const ratio = cap ? held / cap : held ? 1 : 0;
                    const tone = held > cap ? 'bg-danger text-white dark:text-night' : ratio >= 1 ? 'bg-danger-bg text-danger-fg' : ratio >= 0.75 ? 'bg-warning-bg text-warning-fg' : held ? 'bg-info-bg text-info-fg' : 'text-fg-3';
                    return (
                      <td key={d.key} className="px-1 py-1.5 text-center">
                        <span className={`mono inline-block min-w-[3.2rem] rounded-md px-1.5 py-1 text-[12px] ${tone}`} title={`${held} of ${cap} held on ${d.day}`}>
                          {held}/{cap}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      <p className="text-[13px] text-fg-3">Blue: some held · amber: three quarters or more · red: full (overbooked shows solid red).</p>
    </main>
  );
}
