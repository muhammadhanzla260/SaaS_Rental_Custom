import { coachHours } from '@rental/db';
import { getTenantContext } from '@/server/context';
import { db } from '@/server/db';
import { HoursView } from './hours-view';

export const metadata = { title: 'Hours' };

/** The coach's hours: the clock switch, this pay period's shifts, totals and (if the workspace shows it) pay. */
export default async function CoachHoursPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ p?: string }> }) {
  const { tenant: slug } = await params;
  const { p } = await searchParams;
  const ctx = await getTenantContext(slug);
  const offset = Math.min(0, Math.max(-26, Number.parseInt(p ?? '0', 10) || 0));
  const hours = await coachHours(db, ctx.tenant.id, ctx.user.id, { offset });
  return <HoursView slug={slug} tz={ctx.tenant.timezone} readOnly={ctx.readOnly} data={JSON.parse(JSON.stringify(hours))} />;
}
