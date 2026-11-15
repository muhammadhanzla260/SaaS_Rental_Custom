import { notFound } from 'next/navigation';
import { listClasses, listExtras, listProtection, listRatePlans } from '@rental/cars/server';
import { format, money, toMajorString } from '@rental/kernel';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { RatesView } from './rates-view';

export const metadata = { title: 'Rates & extras' };

export default async function RatesPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'orders.view');
  if (!ctx.tenant.verticals.includes('cars')) notFound();
  const cur = ctx.tenant.currency;
  const fm = (n: number | null | undefined) => (n == null ? '—' : format(money(n, cur), ctx.tenant.locale));
  const mj = (n: number | null | undefined) => (n == null ? '' : toMajorString(money(n, cur)));
  const [classes, plans, extras, protection] = await Promise.all([listClasses(db, ctx.tenant.id), listRatePlans(db, ctx.tenant.id), listExtras(db, ctx.tenant.id), listProtection(db, ctx.tenant.id)]);
  return (
    <RatesView
      slug={slug}
      currency={cur}
      canManage={ctx.can('catalog.manage') && !ctx.readOnly}
      classes={classes.map((c) => {
        const p = plans.find((x) => x.classId === c.id && x.active && !x.locationId);
        return {
          classId: c.id,
          className: c.name,
          classCode: c.code,
          plan: p
            ? {
                code: p.code, name: p.name,
                show: { daily: fm(p.daily), weekly: fm(p.weekly), monthly: fm(p.monthly), excess: fm(p.excessPerKm), km: p.kmPerDay == null ? 'Unlimited' : `${p.kmPerDay} km/day${p.kmPerMonth ? ` · ${p.kmPerMonth.toLocaleString()} km/month` : ''}`, minDays: p.minDays },
                edit: { daily: mj(p.daily), weekly: mj(p.weekly), monthly: mj(p.monthly), hourly: mj(p.hourly), kmPerDay: p.kmPerDay?.toString() ?? '', kmPerMonth: p.kmPerMonth?.toString() ?? '', excessPerKm: mj(p.excessPerKm), minDays: String(p.minDays) },
              }
            : null,
        };
      })}
      extras={extras.map((e) => ({ code: e.code, label: e.label, per: e.per, price: fm(e.price), cap: e.capPerUnit == null ? null : fm(e.capPerUnit), stock: e.stock, edit: { code: e.code, label: e.label, price: mj(e.price), per: e.per, capPerUnit: mj(e.capPerUnit), stock: e.stock?.toString() ?? '' } }))}
      protection={protection.map((p) => ({ code: p.code, label: p.label, perDay: fm(p.perDay), excess: p.excess == null ? null : fm(p.excess), edit: { code: p.code, label: p.label, perDay: mj(p.perDay), excess: mj(p.excess) } }))}
    />
  );
}
