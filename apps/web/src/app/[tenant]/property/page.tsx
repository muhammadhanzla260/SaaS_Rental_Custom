import Link from 'next/link';
import { P } from '@rental/property';
import { listProperties, trustSummary, workspaceSettings } from '@rental/property/server';
import { Card, CardHeader, EmptyState, Kpi, LinkButton, Notice, PageTitle } from '@/components/kit/core';
import { addLeaseAction, addPropertyAction, setupTrustAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from './action-form';
import { formRow, Page, Table, Text, today, usd } from './ui';

export const metadata = { title: 'Properties' };

export default async function PropertiesPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ setup?: string }> }) {
  const { tenant: slug } = await params;
  const later = (await searchParams).setup === 'later';
  const ctx = await pageContext(slug, 'property.view');
  const [trust, properties, settings] = await Promise.all([
    trustSummary(db, ctx.tenant.id), listProperties(db, ctx.tenant.id), workspaceSettings(db, ctx.tenant.id),
  ]);
  const vacant = properties.filter((p) => !p.leaseId);

  return (
    <Page>
      <PageTitle title="Properties" sub="Homes you manage, who owns them and who rents them." />
      {!trust.ready && later ? (
        <Notice>
          Bank accounts are not set up yet. You can add properties, tenants and bills; recording payments and paying owners need the accounts.{' '}
          <Link href={`/${slug}/property`} className="font-semibold underline">Set them up</Link>
        </Notice>
      ) : !trust.ready ? (
        <Card className="scroll-mt-20 p-4" id="accounts">
          <CardHeader
            title="Set up your bank accounts"
            sub="A trust account for client money and an operating account for your own. Rent Hatch records them; it never holds money."
            actions={<LinkButton href={`/${slug}/property?setup=later`} variant="ghost" size="sm">Skip for now</LinkButton>}
          />
          {ctx.can('property.approve') ? (
            <ActionForm action={setupTrustAction.bind(null, slug)} submit="Set up accounts" className="mt-3 flex flex-col items-start gap-3" testId="trust-form">
              {(['trust', 'operating'] as const).map((k) => (
                <fieldset key={k} className={formRow}>
                  <legend className="mb-1 text-[13px] font-semibold capitalize">{k} account</legend>
                  <Text label="Bank" name={`${k}Institution`} />
                  <Text label="Account title" name={`${k}Title`} />
                  <Text label="Routing number" name={`${k}Routing`} inputMode="numeric" hint="9 digits, on your checks" />
                  <Text label="Account number" name={`${k}Account`} inputMode="numeric" autoComplete="off" />
                </fieldset>
              ))}
            </ActionForm>
          ) : <Notice className="mt-3">Ask the broker or an admin to set up the accounts.</Notice>}
        </Card>
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5" data-testid="trust-summary">
          <Kpi label="In trust bank" value={usd(trust.cash)} sub="Cleared client money" />
          <Kpi label="Held for owners" value={usd(trust.ownerFunds)} sub="Including money still clearing" />
          <Kpi label="Tenant deposits" value={usd(trust.deposits)} sub="Returned at move-out" />
          <Kpi label="Prepaid rent" value={usd(trust.prepaid)} sub="Paid before it was billed" />
          <Kpi label="Your fees" value={usd(trust.feesDue)} sub="Still in the trust account" />
        </div>
      )}
      {trust.problems > 0 && <Notice kind="danger">{trust.problems} money problem(s) need attention. Affected owners cannot be paid.</Notice>}

      <Card className="p-0">
        {properties.length === 0 ? <EmptyState title="No properties yet" sub="Add the first one below." /> : (
          <Table head={['Code', 'Property', 'Owners', 'Fee', 'Reserve', 'Tenant']}>
            {properties.map((p) => (
              <tr key={p.id}>
                <td className="mono">{p.code}</td>
                <td>{p.name}<span className="block text-fg-3">{p.line1}, {p.city}</span></td>
                <td>{p.owners.map((o) => `${o.name}${p.owners.length > 1 ? ` ${o.shareBp / 100}%` : ''}`).join(', ')}</td>
                <td>{p.managementBp / 100}%</td>
                <td className="mono">{usd(p.reserve)}</td>
                <td>{p.leaseId ? 'Occupied' : 'Vacant'}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {ctx.can('property.manage') && (
        <Card className="scroll-mt-20 p-4" id="add-property">
          <CardHeader title="Add a property" sub="One home and the person who owns it." />
          <ActionForm action={addPropertyAction.bind(null, slug)} submit="Add property" reset className={`mt-3 ${formRow}`} testId="property-form">
            <Text label="Short code" name="code" maxLength={20} placeholder="ELM" hint="Your own nickname, used in lists" />
            <Text label="Property name" name="name" placeholder="Elm House" />
            <Text label="Street" name="line1" />
            <Text label="City" name="city" defaultValue="San Antonio" />
            <Text label="State" name="region" defaultValue="TX" maxLength={2} />
            <Text label="Owner name" name="ownerName" />
            <Text label="Owner email" name="ownerEmail" type="email" />
            <Text label="Management fee %" name="fee" hint="Your share of rent collected" inputMode="decimal" defaultValue={String((settings[P.managementBp.key] as number) / 100)} />
            <Text label="Minimum monthly fee $" name="minimum" inputMode="decimal" hint="0 for none" defaultValue={String((settings[P.minimumFeeMinor.key] as number) / 100)} />
            <Text label="Repair reserve $" name="reserve" hint="Kept back from payouts for repairs" inputMode="decimal" defaultValue={String((settings[P.reserveMinor.key] as number) / 100)} />
            <Text label="Managed from" name="startsOn" type="date" defaultValue={today(ctx.tenant.timezone)} />
          </ActionForm>
        </Card>
      )}

      {ctx.can('property.manage') && vacant.length > 0 && (
        <Card className="scroll-mt-20 p-4" id="add-tenant">
          <CardHeader title="Add a tenant" sub="Choose a vacant home and set the monthly rent." />
          <ActionForm action={addLeaseAction.bind(null, slug)} submit="Add lease" reset className={`mt-3 ${formRow}`} testId="lease-form">
            <label className="flex flex-col gap-1.5 text-[13px] font-semibold">Property
              <select name="propertyId" className="h-9 rounded-lg border border-control bg-surface px-2 font-normal">
                {vacant.map((p) => <option key={p.id} value={p.id}>{p.code} - {p.name}</option>)}
              </select>
            </label>
            <Text label="Tenant name" name="tenantName" />
            <Text label="Tenant email" name="tenantEmail" type="email" />
            <Text label="Monthly rent $" name="rent" inputMode="decimal" />
            <Text label="Lease starts" name="startsOn" id="leaseStartsOn" type="date" defaultValue={today(ctx.tenant.timezone)} />
          </ActionForm>
        </Card>
      )}
    </Page>
  );
}
