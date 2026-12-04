import { PAGE_SIZE, Pager, pageOf } from '@/components/pager';
import { accountingBadge, getCustomer, listCustomers, type CustomerFilter } from '@rental/db';
import { pageContext } from '@/server/guards';
import { db } from '@/server/db';
import { CustomersView } from './customers-view';

export const metadata = { title: 'Customers' };

const FILTERS: CustomerFilter[] = ['all', 'people', 'organizations', 'repeat'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function CustomersPage({
  params, searchParams,
}: { params: Promise<{ tenant: string }>; searchParams: Promise<{ q?: string; f?: string; id?: string; page?: string }> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await pageContext(slug, 'orders.view');
  // Car rental businesses see car bookings; a business running both sees both.
  const carsOnly = !ctx.tenant.verticals.includes('events');
  const scope = carsOnly ? ('cars' as const) : ctx.tenant.verticals.includes('cars') ? ('all' as const) : undefined;
  const filter = (FILTERS as string[]).includes(sp.f ?? '') ? (sp.f as CustomerFilter) : 'all';
  const q = (sp.q ?? '').slice(0, 80);
  const [list, profile, badge] = await Promise.all([
    listCustomers(db, ctx.tenant.id, { search: q, filter, limit: PAGE_SIZE + 1, offset: (pageOf(sp.page) - 1) * PAGE_SIZE, verticals: scope }),
    sp.id && UUID.test(sp.id) ? getCustomer(db, ctx.tenant.id, sp.id, { verticals: scope }) : Promise.resolve(null),
    sp.id && UUID.test(sp.id) && !carsOnly ? accountingBadge(db, ctx.tenant.id, 'customer', sp.id) : Promise.resolve(null),
  ]);
  const page = pageOf(sp.page);
  const hasNext = list.rows.length > PAGE_SIZE;
  list.rows = list.rows.slice(0, PAGE_SIZE);
  return (
    <>
    <CustomersView
      slug={slug}
      rows={list.rows.map((r) => ({
        id: r.id, name: r.displayName ?? 'Unnamed', kind: r.kind, email: r.email, phone: r.phone, country: r.country, tags: r.tags, taxExempt: r.taxExempt,
        repeat: r.repeat, orderCount: r.orderCount, eventCount: r.eventCount, carCount: r.carCount, lifetimeCents: r.lifetimeCents, balanceCents: r.balanceCents, lastEventAt: r.lastEventAt, lastStatus: r.lastStatus,
      }))}
      counts={list.counts}
      filter={filter}
      q={q}
      profile={profile}
      accounting={badge ? { ...badge, syncedAt: badge.syncedAt?.toISOString() ?? null } : null}
      currency={ctx.tenant.currency}
      country={ctx.tenant.country}
      cars={carsOnly}
      both={ctx.tenant.verticals.includes('events') && ctx.tenant.verticals.includes('cars')}
      perms={{ canEdit: ctx.can('customers.manage'), canCredit: ctx.can('payments.refund'), canOrder: ctx.can('orders.create') }}
    />
    <Pager path={`/${slug}/customers`} params={{ q: sp.q, f: sp.f }} page={page} hasNext={hasNext} />
    </>
  );
}
