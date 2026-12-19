import Link from 'next/link';
import { notFound } from 'next/navigation';
import { emergencyPhone, portalFor, tenantOverview, WO_CATEGORIES, WO_CATEGORY_LABELS } from '@rental/property/server';
import { Notice, PageTitle } from '@rental/ui';
import { requireUser } from '@/server/context';
import { db } from '@/server/db';
import { RepairForm } from './repair-form';

export const metadata = { title: 'Report a problem' };

export default async function NewRepairPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const user = await requireUser(`/tenant/${slug}/repairs/new`);
  const me = /^[a-z0-9-]{1,60}$/.test(slug) ? await portalFor(db, user.id, slug, 'tenant') : null;
  if (!me) notFound();
  const { leases } = await tenantOverview(db, me.tenant_id, me.party_id);
  const phone = await emergencyPhone(db, me.tenant_id);
  return (
    <main id="main" className="mx-auto flex w-full max-w-[560px] flex-col gap-5 px-4 py-5">
      <Link href={`/tenant/${slug}`} className="flex min-h-11 items-center text-sm font-semibold text-accent-text">← Back</Link>
      <PageTitle title="Report a problem" sub={leases.map((l) => `${l.property}, ${l.line1}`).join(' · ') || me.business} />
      <Notice>Fire, gas or flooding? Call 911 first{phone ? <>, then <a className="font-semibold underline" href={`tel:${phone.replace(/(?!^\+)[^\d]/g, '')}`}>{phone}</a></> : ', then the office'}.</Notice>
      {leases.length === 0 ? <Notice>We could not find your lease. Please call {me.business}.</Notice>
        : <RepairForm slug={slug} categories={WO_CATEGORIES.map((c) => ({ value: c, label: WO_CATEGORY_LABELS[c] }))} />}
    </main>
  );
}
