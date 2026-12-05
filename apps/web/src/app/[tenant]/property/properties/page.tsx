import Link from 'next/link';
import { P } from '@rental/property';
import { listProperties, workspaceSettings } from '@rental/property/server';
import { Card, EmptyState, PageTitle, Pill } from '@/components/kit/core';
import { addLeaseAction, addPropertyAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { Panel } from '../panel';
import { Page, Text, today, usd } from '../ui';

export const metadata = { title: 'Properties' };

export default async function PropertiesPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ new?: string }> }) {
  const { tenant: slug } = await params;
  const openNew = (await searchParams).new === 'property';
  const ctx = await pageContext(slug, 'property.view');
  const [properties, settings] = await Promise.all([listProperties(db, ctx.tenant.id), workspaceSettings(db, ctx.tenant.id)]);
  const base = `/${slug}/property`;
  const manage = ctx.can('property.manage');

  const addProperty = manage && (
    <Panel label="Add property" title="Add a property" sub="One home and the person who owns it. You can change the fee and reserve per home." action={addPropertyAction.bind(null, slug)} submit="Save property" testId="property-form" defaultOpen={openNew}>
      <Text label="Property name" name="name" placeholder="Elm House" />
      <Text label="Short code" name="code" maxLength={20} placeholder="ELM" hint="Your own nickname for lists" />
      <Text label="Street" name="line1" />
      <div className="grid grid-cols-[1fr_88px] gap-3">
        <Text label="City" name="city" defaultValue="San Antonio" />
        <Text label="State" name="region" defaultValue="TX" maxLength={2} />
      </div>
      <Text label="Owner's name" name="ownerName" />
      <Text label="Owner's email" name="ownerEmail" type="email" hint="Used for their owner login and statements" />
      <div className="grid grid-cols-2 gap-3">
        <Text label="Your fee %" name="fee" inputMode="decimal" defaultValue={String((settings[P.managementBp.key] as number) / 100)} hint="Of rent collected" />
        <Text label="Minimum fee $" name="minimum" inputMode="decimal" defaultValue={String((settings[P.minimumFeeMinor.key] as number) / 100)} hint="Per month, 0 for none" />
      </div>
      <Text label="Repair reserve $" name="reserve" inputMode="decimal" defaultValue={String((settings[P.reserveMinor.key] as number) / 100)} hint="Kept back from owner payouts for repairs" />
      <Text label="You manage it from" name="startsOn" type="date" defaultValue={today(ctx.tenant.timezone)} />
    </Panel>
  );

  return (
    <Page>
      <PageTitle title="Properties" sub="The homes you manage, who owns them and who rents them." actions={addProperty} />
      {properties.length === 0 ? (
        <Card className="p-0"><EmptyState title="No properties yet" sub="Add your first home to start collecting rent." /></Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {properties.map((p) => (
            <Card key={p.id} className="flex flex-col gap-4 p-5" data-testid="property-card">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-base font-bold">{p.name}</p>
                  <p className="truncate text-sm text-fg-3">{p.line1}, {p.city} · {p.code}</p>
                </div>
                <Pill tone={p.leaseId ? 'success' : 'warning'}>{p.leaseId ? 'Rented' : 'Vacant'}</Pill>
              </div>
              <dl className="grid grid-cols-3 gap-3 text-sm">
                <div><dt className="text-fg-3">Owner</dt><dd className="font-medium">{p.owners.map((o) => `${o.name}${p.owners.length > 1 ? ` ${o.shareBp / 100}%` : ''}`).join(', ')}</dd></div>
                <div><dt className="text-fg-3">Your fee</dt><dd className="font-medium">{p.managementBp / 100}%</dd></div>
                <div><dt className="text-fg-3">Repair reserve</dt><dd className="mono font-medium">{usd(p.reserve)}</dd></div>
              </dl>
              <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-subtle pt-3">
                {p.leaseId ? (
                  <>
                    <span className="text-sm">Rented to <strong>{p.tenant}</strong></span>
                    <span className="flex gap-3 text-sm font-semibold">
                      <Link href={`${base}/rent`} className="text-accent-text hover:underline">Rent</Link>
                      <Link href={`${base}/move-out`} className="text-accent-text hover:underline">Move out</Link>
                      <Link href={`${base}/documents?property=${p.id}`} className="text-accent-text hover:underline">Documents</Link>
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-sm text-fg-2">No tenant yet</span>
                    {manage && (
                      <Panel label="Add tenant" title={`Add a tenant to ${p.name}`} sub="Who rents it and for how much." action={addLeaseAction.bind(null, slug)} submit="Save tenant" testId="lease-form" hidden={{ propertyId: p.id }} variant="secondary">
                        <Text label="Tenant's name" name="tenantName" />
                        <Text label="Tenant's email" name="tenantEmail" type="email" hint="Used for their tenant login" />
                        <Text label="Monthly rent $" name="rent" inputMode="decimal" />
                        <Text label="Lease starts" name="startsOn" type="date" defaultValue={today(ctx.tenant.timezone)} />
                        <Text label="Lease ends" name="termEndsOn" type="date" required={false} hint="Leave empty for month to month. Used for renewal reminders." />
                        <label className="flex items-start gap-2 text-sm">
                          <input type="checkbox" name="existing" className="mt-1" />
                          <span>This tenant was already living here when you took over<span className="block text-xs text-fg-3">No placement fee is charged to the owner.</span></span>
                        </label>
                      </Panel>
                    )}
                  </>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </Page>
  );
}
