import { notFound } from 'next/navigation';
import { listClasses, listRatePlans, listReservations, listVehicles } from '@rental/cars/server';
import { format, money } from '@rental/kernel';
import { listLocations } from '@rental/db';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { FleetView } from '../../fleet-view';

export const metadata = { title: 'Car class' };

const STATUSES = ['available', 'maintenance', 'out_of_service', 'retired'] as const;
const UUID = /^[0-9a-f-]{36}$/i;

/** One class: its figures, prices and every car in it (opened from a class card on Fleet). */
export default async function ClassPage({ params, searchParams }: { params: Promise<{ tenant: string; id: string }>; searchParams: Promise<{ q?: string; status?: string; after?: string }> }) {
  const { tenant: slug, id } = await params;
  const sp = await searchParams;
  const ctx = await pageContext(slug, 'orders.view');
  if (!UUID.test(id)) notFound();
  const classes = await listClasses(db, ctx.tenant.id);
  const cls = classes.find((c) => c.id === id);
  if (!cls) notFound();
  const status = (STATUSES as readonly string[]).includes(sp.status ?? '') ? sp.status : undefined;
  const [plate, after] = (sp.after ?? '').split('|');
  const cursor = plate && after && UUID.test(after) ? { plate, id: after } : null;
  const now = new Date();
  const [locations, page, all, plans, onRent] = await Promise.all([
    listLocations(db, ctx.tenant.id),
    listVehicles(db, ctx.tenant.id, { classId: id, q: sp.q?.slice(0, 60), status, after: cursor, limit: 50 }),
    listVehicles(db, ctx.tenant.id, { classId: id, limit: 200 }),
    listRatePlans(db, ctx.tenant.id),
    listReservations(db, ctx.tenant.id, { from: now, to: now, statuses: ['on_rent'] }),
  ]);
  const locName = new Map(locations.map((l) => [l.id, l.name]));
  const plan = plans.find((p) => p.classId === id && !p.locationId && p.active) ?? plans.find((p) => p.classId === id && p.active);
  const fm = (n: number) => format(money(n, plan?.currency ?? ctx.tenant.currency), ctx.tenant.locale);
  const rates = plan
    ? [
        { label: 'Day', value: fm(plan.daily) },
        ...(plan.weekly ? [{ label: 'Week', value: fm(plan.weekly) }] : []),
        ...(plan.monthly ? [{ label: 'Month', value: fm(plan.monthly) }] : []),
        { label: 'Distance', value: plan.kmPerDay ? `${plan.kmPerDay} km a day` : 'Unlimited' },
      ]
    : [];
  return (
    <FleetView
      slug={slug}
      tenantId={ctx.tenant.id}
      canManage={ctx.can('catalog.manage') && !ctx.readOnly}
      classes={classes.map((c) => ({ id: c.id, code: c.code, name: c.name, example: c.example, bookedAs: c.bookedAs, vehicles: c.vehicles, available: c.available }))}
      models={[]}
      locations={locations.filter((l) => l.isActive).map((l) => ({ id: l.id, label: l.name }))}
      vehicles={page.rows.map((v) => ({ ...v, location: locName.get(v.locationId) ?? '' }))}
      next={page.next ? `${page.next.plate}|${page.next.id}` : null}
      filters={{ q: sp.q ?? '', status: status ?? '', classId: id, paged: !!cursor }}
      currency={ctx.tenant.currency}
      emirate={ctx.tenant.country === 'AE' ? 'Dubai' : ''}
      expiring={[]}
      focus={{
        id: cls.id, code: cls.code, name: cls.name, example: cls.example, bookedAs: cls.bookedAs, vehicles: cls.vehicles, available: cls.available,
        onRent: onRent.filter((r) => r.classId === id).length,
        offRoad: all.rows.filter((v) => v.status === 'maintenance' || v.status === 'out_of_service').length,
        rates,
      }}
    />
  );
}
