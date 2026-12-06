import Link from 'next/link';
import { DOCUMENT_SUBJECTS, leaseChoices, listDocuments, listOwners, listProperties, listVendors, type DocumentSubject } from '@rental/property/server';
import { Card, PageTitle } from '@/components/kit/core';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { DocumentsTable, UploadDocument } from '../documents-table';
import { Page } from '../ui';

export const metadata = { title: 'Documents' };

const TABS: { key: 'all' | DocumentSubject; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'property', label: 'Properties' }, { key: 'lease', label: 'Leases' },
  { key: 'owner', label: 'Owners' }, { key: 'tenant', label: 'Tenants' }, { key: 'vendor', label: 'Vendors' },
];

export default async function DocumentsPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ about?: string; property?: string }> }) {
  const { tenant: slug } = await params;
  const q = await searchParams;
  const ctx = await pageContext(slug, 'property.view');
  const about = (DOCUMENT_SUBJECTS as readonly string[]).includes(q.about ?? '') ? (q.about as DocumentSubject) : 'all';
  const propertyId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q.property ?? '') ? q.property : undefined;
  const [docs, properties, leases, owners, vendors] = await Promise.all([
    listDocuments(db, ctx.tenant.id, { propertyId }), listProperties(db, ctx.tenant.id), leaseChoices(db, ctx.tenant.id), listOwners(db, ctx.tenant.id), listVendors(db, ctx.tenant.id),
  ]);
  const shown = about === 'all' ? docs : docs.filter((d) => d.subjectType === about);
  const manage = ctx.can('property.manage');
  const choices = [
    { group: 'Properties', options: properties.map((p) => ({ value: `property:${p.id}`, label: p.name })) },
    { group: 'Leases', options: leases.map((l) => ({ value: `lease:${l.id}`, label: `Lease ${l.number}: ${l.tenant}, ${l.property}` })) },
    { group: 'Owners', options: owners.map((o) => ({ value: `owner:${o.partyId}`, label: o.name })) },
    { group: 'Tenants', options: leases.map((l) => ({ value: `tenant:${l.tenantPartyId}`, label: l.tenant })) },
    { group: 'Vendors', options: vendors.filter((v) => v.active).map((v) => ({ value: `vendor:${v.partyId}`, label: `${v.name} (${v.trade})` })) },
  ].filter((g) => g.options.length > 0);
  const href = (k: string) => `/${slug}/property/documents?about=${k}${propertyId ? `&property=${propertyId}` : ''}`;

  return (
    <Page>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageTitle title="Documents" sub="Leases, inspection photos, invoices, W-9s and agreements. Choose what each owner and tenant can see in their portal." />
        {manage && choices.length > 0 && <UploadDocument slug={slug} choices={choices} />}
      </div>
      <nav className="flex flex-wrap gap-2" aria-label="Filter documents">
        {TABS.map((t) => (
          <Link key={t.key} href={href(t.key)} aria-current={about === t.key ? 'page' : undefined}
            className={`rounded-full border px-3 py-1 text-sm font-semibold ${about === t.key ? 'border-accent bg-accent-soft text-accent-text' : 'border-subtle text-fg-2 hover:bg-sunken'}`}>
            {t.label}
          </Link>
        ))}
        {propertyId && (
          <Link href={`/${slug}/property/documents?about=${about}`} className="rounded-full border border-subtle px-3 py-1 text-sm text-fg-2 hover:bg-sunken">
            {properties.find((p) => p.id === propertyId)?.name ?? 'One property'} ✕
          </Link>
        )}
      </nav>
      <Card className="p-0" data-testid="documents">
        <DocumentsTable slug={slug} docs={shown} manage={manage} />
      </Card>
    </Page>
  );
}
