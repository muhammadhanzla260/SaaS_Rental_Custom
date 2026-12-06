import Link from 'next/link';
import { operatingDashboard, type Ratio } from '@rental/property/server';
import { Card, PageTitle } from '@/components/kit/core';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { Page, today, usd } from '../ui';

export const metadata = { title: 'Operating dashboard' };

const pct = (r: Ratio) => (r.of ? `${Math.round((r.n / r.of) * 100)}%` : '–');
const shift = (period: string, months: number) => {
  const [y, m] = period.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + months, 1));
  return d.toISOString().slice(0, 7);
};
const monthName = (period: string) => new Date(`${period}-01T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function Metric({ label, value, detail, testId }: { label: string; value: string; detail: string; testId: string }) {
  return (
    <Card className="flex flex-col gap-1 p-4" data-testid={testId}>
      <p className="text-xs font-semibold uppercase tracking-wide text-fg-3">{label}</p>
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
      <p className="text-sm text-fg-3">{detail}</p>
    </Card>
  );
}

export default async function DashboardPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ month?: string }> }) {
  const { tenant: slug } = await params;
  const { month } = await searchParams;
  const ctx = await pageContext(slug, 'property.view');
  const current = today(ctx.tenant.timezone).slice(0, 7);
  const period = month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month <= current ? month : current;
  const d = await operatingDashboard(db, ctx.tenant.id, period);
  const occ: Ratio = { n: d.occupiedHomeDays.occupied, of: d.occupiedHomeDays.available };
  const rent: Ratio = { n: d.rent.collected, of: d.rent.due };

  return (
    <Page>
      <PageTitle title="Operating dashboard" sub="The numbers from the business plan, reviewed each month alongside contribution per occupied home." />
      <div className="flex flex-wrap items-center gap-3 text-sm" data-testid="dashboard-month">
        <Link href={`/${slug}/property/dashboard?month=${shift(period, -1)}`} className="text-accent-text hover:underline">← {monthName(shift(period, -1))}</Link>
        <span className="font-semibold">{monthName(period)}{d.partial ? ` (to ${d.end})` : ''}</span>
        {period < current && <Link href={`/${slug}/property/dashboard?month=${shift(period, 1)}`} className="text-accent-text hover:underline">{monthName(shift(period, 1))} →</Link>}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Metric testId="m-conversion" label="Owner inquiry to signed" value={pct(d.ownerConversion.trailing12)}
          detail={`${d.ownerConversion.trailing12.n} of ${d.ownerConversion.trailing12.of} leads in the last 12 months. This month: ${d.ownerConversion.month.n} signed of ${d.ownerConversion.month.of} decided. ${d.ownerConversion.open} open.`} />
        <Metric testId="m-homes" label="Homes under management" value={String(d.homes)} detail={`With an active management agreement on ${d.end}.`} />
        <Metric testId="m-days-to-lease" label="Market-ready to signed lease" value={d.daysToLease.average === null ? '–' : `${d.daysToLease.average} days`}
          detail={d.daysToLease.leases ? `Average over ${d.daysToLease.leases} lease${d.daysToLease.leases === 1 ? '' : 's'} signed this month, from the day the listing went live.` : 'No lease from a listing was signed this month.'} />
        <Metric testId="m-occupancy" label="Occupied home-days" value={`${occ.n.toLocaleString('en-US')}`}
          detail={occ.of ? `${pct(occ)} of ${occ.of.toLocaleString('en-US')} available home-days (${d.days} days × homes).` : 'No homes under management.'} />
        <Metric testId="m-rent" label="Rent collected against due" value={pct(rent)} detail={`${usd(d.rent.collected)} of ${usd(d.rent.due)} rent due this month.`} />
        <Metric testId="m-repairs" label="Repair acknowledgment" value={d.repairAck.averageHours === null ? '–' : `${d.repairAck.averageHours} h`}
          detail={d.repairAck.within1Day.of ? `${d.repairAck.within1Day.n} of ${d.repairAck.within1Day.of} repair requests answered within a day (target: one business day).${d.repairAck.waiting ? ` ${d.repairAck.waiting} not answered yet.` : ''}` : 'No repair requests this month.'} />
        <Metric testId="m-renewals" label="Renewal rate" value={pct(d.renewals)} detail={d.renewals.of ? `${d.renewals.n} of ${d.renewals.of} renewal offers decided this month were accepted.` : 'No renewal offer was decided this month.'} />
        <Metric testId="m-statements" label="On-time owner statements" value={d.statements.issued ? `${d.statements.onTime} of ${d.statements.issued}` : '–'}
          detail={d.statements.issued ? `Issued by ${d.statements.dueOn}. ${d.statements.owners} owner${d.statements.owners === 1 ? '' : 's'} with homes under management.` : d.statements.notDueYet ? `Statements for this month are due by ${d.statements.dueOn}.` : `None issued; they were due by ${d.statements.dueOn}.`} />
        <Metric testId="m-contribution" label="Contribution per occupied home" value={d.contribution.perHome === null ? '–' : usd(d.contribution.perHome)}
          detail={`${usd(d.contribution.feesEarned)} fees earned ÷ ${d.contribution.occupiedHomes} occupied homes − ${usd(d.contribution.servicingCost)} servicing cost (change it in Settings).`} />
      </div>
    </Page>
  );
}
