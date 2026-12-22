import Link from 'next/link';
import { P } from '@rental/property';
import { customValuesMap, floodAnswersAll, listCustomFields, listOwnerLeads, listProperties, workspaceSettings } from '@rental/property/server';
import { Card, EmptyState, PageTitle, Pill } from '@rental/ui';
import { addLeaseAction, addPropertyAction, feeTermsAction, saveCustomValuesAction } from '@/server/actions/property';
import { floodAnswersAction, propertyFormDetailsAction } from '@/server/actions/forms';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { Panel } from '../panel';
import { Choose, Page, Text, today, usd, dollars } from '../ui';

const feeText = (p: { feeMode: string; managementBp: number; feeFlat: number }) => {
  const pct = `${p.managementBp / 100}%`;
  const flat = usd(p.feeFlat);
  return p.feeMode === 'flat' ? `${flat} a month` : p.feeMode === 'flat_plus_percent' ? `${flat} + ${pct}` : p.feeMode === 'greater_of' ? `${pct} or ${flat}, whichever is more` : pct;
};

export const metadata = { title: 'Properties' };

export default async function PropertiesPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ new?: string }> }) {
  const { tenant: slug } = await params;
  const openNew = (await searchParams).new === 'property';
  const ctx = await pageContext(slug, 'property.view');
  const [properties, settings, fields, values, leads, flood] = await Promise.all([listProperties(db, ctx.tenant.id), workspaceSettings(db, ctx.tenant.id), listCustomFields(db, ctx.tenant.id, 'property'), customValuesMap(db, ctx.tenant.id, 'property'), listOwnerLeads(db, ctx.tenant.id), floodAnswersAll(db, ctx.tenant.id)]);
  // Owners who signed the management agreement, one entry each.
  const signed = [...new Map(leads.filter((l) => l.stage === 'signed' && l.ownerPartyId).map((l) => [l.ownerPartyId!, l])).values()];
  const live = fields.filter((f) => f.active);
  const base = `/${slug}`;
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
      <div className="grid grid-cols-2 gap-3">
        <Text label="County" name="county" required={false} placeholder="Bexar" />
        <Text label="ZIP code" name="postalCode" required={false} inputMode="numeric" maxLength={10} />
      </div>
      <Choose label="What it is" name="use" defaultValue="" required>
        <option value="" disabled>Choose…</option>
        <option value="residential">Residential (a home)</option>
        <option value="commercial">Commercial (office, retail, warehouse)</option>
      </Choose>
      <Choose label="Owner who signed" name="ownerPartyId" defaultValue={signed[0]?.ownerPartyId ?? ''}>
        <option value="">A new owner (fill in below)</option>
        {signed.map((l) => <option key={l.ownerPartyId!} value={l.ownerPartyId!}>{l.name}{l.propertyAddress ? ` · ${l.propertyAddress}` : ''}</option>)}
      </Choose>
      <Text label="New owner's name" name="ownerName" required={false} hint="Only if the owner is not in the list above" />
      <Text label="New owner's email" name="ownerEmail" type="email" required={false} hint="Used for their owner login and statements" />
      <div className="grid grid-cols-2 gap-3">
        <Text label="Your fee %" name="fee" inputMode="decimal" defaultValue={String((settings[P.managementBp.key] as number) / 100)} hint="Of rent collected" />
        <Text label="Minimum fee $" name="minimum" inputMode="decimal" defaultValue={dollars(settings[P.minimumFeeMinor.key] as number)} hint="Per month, 0 for none" />
      </div>
      <Text label="Repair reserve $" name="reserve" inputMode="decimal" defaultValue={dollars(settings[P.reserveMinor.key] as number)} hint="Kept back from owner payouts for repairs" />
      <Text label="You manage it from" name="startsOn" type="date" defaultValue={today(ctx.tenant.timezone)} />
    </Panel>
  );

  return (
    <Page>
      <PageTitle title="Properties" sub="The homes you manage, who owns them and who rents them." actions={addProperty} />
      {properties.length === 0 ? (
        <Card className="p-0"><EmptyState title="No properties yet" sub="Add your first home to start collecting rent." /></Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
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
                <div><dt className="text-fg-3">Your fee</dt><dd className="font-medium" data-testid="fee-text">{feeText(p)}</dd></div>
                <div><dt className="text-fg-3">Repair reserve</dt><dd className="mono font-medium">{usd(p.reserve)}</dd></div>
              </dl>
              {live.length > 0 && (
                <dl className="grid grid-cols-2 gap-2 text-sm" data-testid="custom-values">
                  {live.map((f) => <div key={f.id}><dt className="text-fg-3">{f.label}</dt><dd className="font-medium">{values.get(p.id)?.[f.id] ?? '–'}</dd></div>)}
                </dl>
              )}
              {manage && (
                <div className="flex flex-wrap gap-2">
                  <Panel label="Change fee" title={`Your fee for ${p.name}`} sub="Applies to rent due from today. Rent already due keeps the old fee." action={feeTermsAction.bind(null, slug)} submit="Save fee" hidden={{ propertyId: p.id }} variant="secondary" plus={false} testId="fee-form">
                    <Choose label="How the fee works" name="mode" defaultValue={p.feeMode}>
                      <option value="percent">A % of rent collected</option>
                      <option value="flat">A flat amount each month</option>
                      <option value="flat_plus_percent">A flat amount plus a %</option>
                      <option value="greater_of">A % or a flat amount, whichever is more</option>
                    </Choose>
                    <Text label="Percent %" name="percent" inputMode="decimal" required={false} defaultValue={String(p.managementBp / 100)} hint="Not used for a flat fee" />
                    <Text label="Flat amount $" name="flat" inputMode="decimal" required={false} defaultValue={p.feeFlat ? String(p.feeFlat / 100) : ''} hint="Not used for a % fee" />
                  </Panel>
                  <Panel label={p.use === 'commercial' ? 'Commercial · form details' : 'Form details'} title={`Form details for ${p.name}`} sub="What the forms need: residential or commercial decides which forms are offered for this home; county and ZIP fill in on them."
                    action={propertyFormDetailsAction.bind(null, slug)} submit="Save" hidden={{ propertyId: p.id }} variant="secondary" plus={false} testId="form-details">
                    <Choose label="What it is" name="use" defaultValue={p.use}>
                      <option value="residential">Residential (a home)</option>
                      <option value="commercial">Commercial (office, retail, warehouse)</option>
                    </Choose>
                    <Text label="County" name="county" required={false} defaultValue={p.county ?? ''} placeholder="Bexar" />
                    <Text label="ZIP code" name="postalCode" required={false} defaultValue={p.postalCode ?? ''} inputMode="numeric" maxLength={10} />
                  </Panel>
                  <Panel label={flood.has(p.id) ? 'Flood answers' : 'Add flood answers'} title={`Flood answers for ${p.name}`} sub="Texas Property Code 92.0135: every lease needs the landlord's flood notice (TREC 54-1). These answers fill it on each new lease. Ask the owner; they are the landlord's answers." action={floodAnswersAction.bind(null, slug)} submit="Save" hidden={{ propertyId: p.id }} variant="secondary" plus={false} testId="flood-form">
                    <Choose label="Is the home in a 100-year floodplain?" name="in100yr" defaultValue={flood.get(p.id)?.in100yr ?? ''}><option value="">Choose</option><option value="yes">Yes</option><option value="no">No</option></Choose>
                    <Choose label="Is the home in a 500-year floodplain?" name="in500yr" defaultValue={flood.get(p.id)?.in500yr ?? ''}><option value="">Choose</option><option value="yes">Yes</option><option value="no">No</option></Choose>
                    <Choose label="Has the home flooded in the last 5 years?" name="flooded5yrs" defaultValue={flood.get(p.id)?.flooded5yrs ?? ''}><option value="">Choose</option><option value="yes">Yes</option><option value="no">No</option></Choose>
                    <Text label="Details" name="note" required={false} defaultValue={flood.get(p.id)?.note ?? ''} hint="If it flooded: when, and how much" />
                  </Panel>
                  {live.length > 0 && (
                    <Panel label="Details" title={`Details for ${p.name}`} action={saveCustomValuesAction.bind(null, slug)} submit="Save details" hidden={{ entity: 'property', entityId: p.id }} variant="secondary" plus={false} testId="custom-values-form">
                      {live.map((f) => f.kind === 'yes_no' || f.kind === 'choice' ? (
                        <Choose key={f.id} label={f.label} name={`cf_${f.id}`} defaultValue={values.get(p.id)?.[f.id] ?? ''}>
                          <option value="">–</option>
                          {(f.kind === 'yes_no' ? ['yes', 'no'] : f.choices).map((c) => <option key={c} value={c}>{c}</option>)}
                        </Choose>
                      ) : (
                        <Text key={f.id} label={f.label} name={`cf_${f.id}`} required={false} type={f.kind === 'date' ? 'date' : 'text'} inputMode={f.kind === 'number' ? 'decimal' : undefined} defaultValue={values.get(p.id)?.[f.id] ?? ''} />
                      ))}
                    </Panel>
                  )}
                </div>
              )}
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
