import { notFound } from 'next/navigation';
import { expiringDocuments, listClasses, listModels, listVehicles } from '@rental/cars/server';
import { listLocations } from '@rental/db';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { FleetView } from './fleet-view';

export const metadata = { title: 'Fleet' };

const STATUSES = ['available', 'maintenance', 'out_of_service', 'retired'] as const;

export default async function FleetPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ q?: string; status?: string; class?: string; after?: string }> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await pageContext(slug, 'orders.view');
  if (!ctx.tenant.verticals.includes('cars')) notFound();
  const status = (STATUSES as readonly string[]).includes(sp.status ?? '') ? sp.status : undefined;
  const [plate, id] = (sp.after ?? '').split('|');
  const after = plate && id && /^[0-9a-f-]{36}$/i.test(id) ? { plate, id } : null;
  const [expiring, classes, models, locations, page] = await Promise.all([
    expiringDocuments(db, ctx.tenant.id, 30),
    listClasses(db, ctx.tenant.id),
    listModels(db, ctx.tenant.id),
    listLocations(db, ctx.tenant.id),
    listVehicles(db, ctx.tenant.id, { q: sp.q?.slice(0, 60), status, classId: sp.class && /^[0-9a-f-]{36}$/i.test(sp.class) ? sp.class : undefined, after, limit: 50 }),
  ]);
  const locName = new Map(locations.map((l) => [l.id, l.name]));
  return (
    <FleetView
      slug={slug}
      tenantId={ctx.tenant.id}
      canManage={ctx.can('catalog.manage') && !ctx.readOnly}
      classes={classes.map((c) => ({ id: c.id, code: c.code, name: c.name, example: c.example, bookedAs: c.bookedAs, vehicles: c.vehicles, available: c.available }))}
      models={models.map((m) => ({ id: m.id, classId: m.classId, label: `${m.make} ${m.model}` }))}
      locations={locations.filter((l) => l.isActive).map((l) => ({ id: l.id, label: l.name }))}
      vehicles={page.rows.map((v) => ({ ...v, location: locName.get(v.locationId) ?? '' }))}
      next={page.next ? `${page.next.plate}|${page.next.id}` : null}
      filters={{ q: sp.q ?? '', status: status ?? '', classId: sp.class ?? '', paged: !!after }}
      currency={ctx.tenant.currency}
      emirate={ctx.tenant.country === 'AE' ? 'Dubai' : ''}
      expiring={expiring.map((x) => ({
        id: x.id,
        label: `${[x.plate_code, x.plate].filter(Boolean).join(' ')} · ${x.make} ${x.model}`,
        what: [x.registration_expiry && `registration ${x.registration_expiry}`, x.insurance_expiry && `insurance ${x.insurance_expiry}`].filter(Boolean).join(', '),
      }))}
    />
  );
}
