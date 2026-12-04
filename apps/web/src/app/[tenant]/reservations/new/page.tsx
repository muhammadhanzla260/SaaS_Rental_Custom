import { notFound } from 'next/navigation';
import { listClasses, listExtras, listProtection } from '@rental/cars/server';
import { getCustomer, listLocations } from '@rental/db';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { CounterBooking } from './counter-booking';

export const metadata = { title: 'New booking' };

export default async function NewReservationPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ customer?: string }> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await pageContext(slug, 'orders.create');
  if (!ctx.tenant.verticals.includes('cars')) notFound();
  // Coming from a customer's profile: start with that customer picked.
  const pre = sp.customer && /^[0-9a-f-]{36}$/i.test(sp.customer) ? await getCustomer(db, ctx.tenant.id, sp.customer, { verticals: 'cars' }).catch(() => null) : null;
  const [classes, locations, extras, protection] = await Promise.all([listClasses(db, ctx.tenant.id), listLocations(db, ctx.tenant.id), listExtras(db, ctx.tenant.id), listProtection(db, ctx.tenant.id)]);
  return (
    <CounterBooking
      slug={slug}
      timezone={ctx.tenant.timezone}
      initialCustomer={pre ? { id: pre.id, name: pre.displayName ?? '', email: pre.email, phone: pre.phone, city: pre.city, kind: pre.kind, taxExempt: pre.taxExempt, orderCount: pre.orderCount, tags: pre.tags } : null}
      country={ctx.tenant.country}
      classes={classes.filter((c) => c.active).map((c) => ({ id: c.id, label: `${c.name}${c.example ? ` · ${c.example}` : ''}`, available: c.available }))}
      locations={locations.filter((l) => l.isActive).map((l) => ({ id: l.id, label: l.name }))}
      extras={extras.filter((e) => e.active).map((e) => ({ code: e.code, label: e.label }))}
      protection={protection.filter((p) => p.active).map((p) => ({ code: p.code, label: p.label }))}
    />
  );
}
