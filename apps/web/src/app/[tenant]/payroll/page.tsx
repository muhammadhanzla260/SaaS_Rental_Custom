import { listLocations, payrollOverview } from '@rental/db';
import { pageContext } from '@/server/guards';
import { db } from '@/server/db';
import { PayrollView } from './payroll-view';

export const metadata = { title: 'Payroll' };

/** Payroll (owner / admin, or anyone granted payroll.manage): timesheets, pay rates, settings. */
export default async function PayrollPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ tab?: string; p?: string }> }) {
  const { tenant: slug } = await params;
  const { tab, p } = await searchParams;
  const ctx = await pageContext(slug, 'payroll.manage');
  const offset = Math.min(4, Math.max(-104, Number.parseInt(p ?? '0', 10) || 0));
  const [overview, locations] = await Promise.all([payrollOverview(db, ctx.tenant.id, { offset }), listLocations(db, ctx.tenant.id)]);
  return (
    <PayrollView
      slug={slug}
      tz={ctx.tenant.timezone}
      readOnly={ctx.readOnly}
      tab={tab === 'rates' || tab === 'settings' ? tab : 'timesheets'}
      data={JSON.parse(JSON.stringify(overview))}
      locations={locations.filter((l) => l.isActive).map((l) => ({ id: l.id, name: l.name, timezone: l.timezone }))}
    />
  );
}
