import { notFound } from 'next/navigation';
import { listClasses, listExtras, listProtection } from '@rental/cars/server';
import { listLocations } from '@rental/db';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { TestBench } from './test-bench';

export const metadata = { title: 'Rule test bench' };

export default async function TestBenchPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'rules.manage');
  if (!ctx.tenant.verticals.includes('cars')) notFound();
  const [classes, locations, extras, protection] = await Promise.all([
    listClasses(db, ctx.tenant.id),
    listLocations(db, ctx.tenant.id),
    listExtras(db, ctx.tenant.id),
    listProtection(db, ctx.tenant.id),
  ]);
  return (
    <TestBench
      slug={slug}
      timezone={ctx.tenant.timezone}
      classes={classes.filter((c) => c.active).map((c) => ({ id: c.id, label: `${c.name} (${c.code})` }))}
      locations={locations.filter((l) => l.isActive).map((l) => ({ id: l.id, label: l.name }))}
      extras={extras.filter((e) => e.active).map((e) => ({ code: e.code, label: e.label }))}
      protection={protection.filter((p) => p.active).map((p) => ({ code: p.code, label: p.label }))}
    />
  );
}
