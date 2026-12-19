import { listLeads } from '@rental/db';
import { pageContext } from '@/server/guards';
import { db } from '@/server/db';
import { LeadsBoard } from './leads-board';

export const metadata = { title: 'Leads' };

export default async function LeadsPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ q?: string }> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await pageContext(slug, 'orders.view');
  const q = (sp.q ?? '').trim().slice(0, 80);
  const board = await listLeads(db, ctx.tenant.id, { search: q });
  return <LeadsBoard slug={slug} board={board} q={q} currency={ctx.tenant.currency} tz={ctx.tenant.timezone} canCreate={ctx.can('orders.create')} />;
}
