import Link from 'next/link';
import { leasesForLeasing, leasingUnits, listApplications, listDisclosures, listListings } from '@rental/property/server';
import { Card, CardHeader, EmptyState, Notice, PageTitle, Pill } from '@rental/ui';
import {
  listingPhotoAction, listingStatusAction, removeListingPhotoAction, saveDisclosureAction, saveListingAction,
} from '@/server/actions/property';
import { feeRefundedAction } from '@/server/actions/operations';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Panel } from '../panel';
import { Choose, Page, Table, Text, usd, dollars } from '../ui';
import { FilePick } from '../file-pick';

export const metadata = { title: 'Leasing' };

const LISTING: Record<string, ['neutral' | 'success' | 'info', string]> = { draft: ['neutral', 'Draft'], published: ['success', 'Live'], closed: ['info', 'Closed'] };
const APP_STATUS: Record<string, ['info' | 'warning' | 'success' | 'danger' | 'neutral', string]> = {
  submitted: ['info', 'New'], screening: ['warning', 'Screening'], approved: ['success', 'Approved'], denied: ['danger', 'Declined'], withdrawn: ['neutral', 'Withdrawn'], leased: ['success', 'Leased'],
};
const SCREEN: Record<string, string> = { accept: 'Recommended', conditional: 'With conditions', decline: 'Not recommended' };
const major = (v: string | null | undefined) => (v == null ? '' : dollars(v));

type ListingRow = Awaited<ReturnType<typeof listListings>>[number];
type Unit = Awaited<ReturnType<typeof leasingUnits>>[number];

function ListingFields({ units, l }: { units: Unit[]; l?: ListingRow }) {
  return (
    <>
      <Choose label="Unit" name="unitId" defaultValue={l?.unitId}>
        {units.map((u) => <option key={u.id} value={u.id}>{u.property} · {u.label}{u.occupied ? ' (has a tenant)' : ''}</option>)}
      </Choose>
      <Text label="Headline" name="headline" defaultValue={l?.headline} hint="E.g. 3-bed house near the Pearl" />
      <label className="flex flex-col gap-1 text-sm font-semibold">Description
        <textarea name="description" rows={5} defaultValue={l?.description ?? ''} className="rounded-lg border border-subtle bg-surface px-3 py-2 font-normal" />
      </label>
      <Text label="Rent a month $" name="rent" inputMode="decimal" defaultValue={major(l?.rent)} />
      <Text label="Deposit $" name="deposit" inputMode="decimal" required={false} defaultValue={major(l?.deposit)} />
      <Text label="Application fee $" name="fee" inputMode="decimal" required={false} defaultValue={major(l?.fee)} hint="Blank uses the fee in Settings" />
      <Text label="Available from" name="availableOn" type="date" required={false} defaultValue={l?.availableOn ?? undefined} />
      <Text label="Bedrooms" name="beds" inputMode="decimal" required={false} defaultValue={l?.beds ? String(Number(l.beds)) : ''} />
      <Text label="Bathrooms" name="baths" inputMode="decimal" required={false} defaultValue={l?.baths ? String(Number(l.baths)) : ''} />
      <Text label="Square feet" name="sqft" inputMode="numeric" required={false} defaultValue={l?.sqft ? String(l.sqft) : ''} />
      <Text label="Pets" name="pets" required={false} defaultValue={l?.pets ?? ''} hint="E.g. Cats and small dogs, $300 pet deposit" />
    </>
  );
}

export default async function LeasingPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [listings, units, apps, leases, disclosures] = await Promise.all([
    listListings(db, ctx.tenant.id), leasingUnits(db, ctx.tenant.id), listApplications(db, ctx.tenant.id), leasesForLeasing(db, ctx.tenant.id), listDisclosures(db, ctx.tenant.id),
  ]);
  const manage = ctx.can('property.manage');
  const admin = ctx.can('settings.manage');
  const open = apps.filter((a) => ['submitted', 'screening', 'approved'].includes(a.status));

  return (
    <Page>
      <PageTitle title="Leasing" sub="List a home, take applications, screen, approve, sign the lease and move the tenant in."
        actions={manage && units.length > 0 ? (
          <Panel label="New listing" title="List a home for rent" sub="It stays a draft until you put it live." action={saveListingAction.bind(null, slug)} submit="Save listing" testId="new-listing">
            <ListingFields units={units} />
          </Panel>
        ) : undefined} />
      <p className="text-sm text-fg-3">Your public rentals page: <a href={`/rentals/${slug}`} target="_blank" rel="noopener" className="font-semibold text-accent-text hover:underline" data-testid="rentals-link">/rentals/{slug}</a></p>

      <Card className="p-0" data-testid="applications">
        <div className="p-5 pb-2"><CardHeader title={`Applications${open.length ? ` (${open.length} open)` : ''}`} sub="Open ones first. Click one to screen it and decide." /></div>
        {apps.length === 0 ? <EmptyState title="No applications yet" sub="Put a listing live and share the link." /> : (
          <Table head={['Application', 'Home', 'Income', 'Fee', 'Screening', 'Status']}>
            {apps.map((a) => (
              <tr key={a.id} data-testid="application-row">
                <td><Link href={`/${slug}/leasing/applications/${a.id}`} className="font-semibold text-accent-text hover:underline">{a.name}</Link><span className="block text-xs text-fg-3">{a.number} · {a.submitted}</span></td>
                <td>{a.headline}</td>
                <td className="whitespace-nowrap">{a.income ? <>{usd(Number(a.income))}<span className="block text-xs text-fg-3">{(Number(a.income) / Number(a.rent)).toFixed(1)}× rent</span></> : '–'}</td>
                <td>{a.fee_status === 'due' ? <Pill tone="warning">Due</Pill> : a.fee_status === 'none' ? '–' : a.fee_status === 'paid' ? 'Paid' : 'Waived'}</td>
                <td>{a.screening ? SCREEN[a.screening] : '–'}</td>
                <td><span className="flex flex-col items-start gap-1"><Pill tone={APP_STATUS[a.status]![0]}>{APP_STATUS[a.status]![1]}</Pill>
                  {['submitted', 'screening'].includes(a.status) && a.decisionDue && <span className={`text-xs ${a.decisionLate ? 'font-semibold text-danger' : 'text-fg-3'}`} data-testid="decision-due">{a.decisionLate ? 'Decision late, was due' : 'Decide by'} {a.decisionDue}</span>}
                  {a.refundDue && !a.refundedAt && <span className={`text-xs ${a.refundLate ? 'font-semibold text-danger' : 'text-fg-3'}`}>Refund the fee by {a.refundDue}</span>}
                  {a.refundedAt && <span className="text-xs text-fg-3">Fee refunded {a.refundedAt}</span>}
                  {a.refundDue && !a.refundedAt && ctx.can('property.money') && (
                    <Panel label="Fee refunded" title={`Fee refunded: ${a.name}`} sub="Record how and when the application fee went back." action={feeRefundedAction.bind(null, slug)} submit="Save" hidden={{ id: a.id }} variant="secondary" plus={false}>
                      <Text label="How" name="note" placeholder="Zelle on 12 Dec, ref 4471" />
                    </Panel>
                  )}</span></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-0" data-testid="listings">
        <div className="p-5 pb-2"><CardHeader title="Listings" sub="Live listings show on your rentals page. Photos are public." /></div>
        {listings.length === 0 ? <EmptyState title="No listings yet" sub={units.length ? 'Press New listing to list a home.' : 'Add a property first.'} /> : (
          <Table head={['Listing', 'Rent', 'Applications', 'Status', '']}>
            {listings.map((l) => (
              <tr key={l.id} data-testid="listing-row">
                <td>
                  <span className="font-semibold">{l.headline}</span>
                  <span className="block text-xs text-fg-3">{l.property} · {l.unit} · {l.photos.length} photo{l.photos.length === 1 ? '' : 's'}</span>
                  {l.status === 'published' && <a href={`/rentals/${slug}/${l.slug}`} target="_blank" rel="noopener" className="text-xs text-accent-text hover:underline">View public page</a>}
                </td>
                <td className="whitespace-nowrap">{usd(Number(l.rent))}</td>
                <td>{l.applications}</td>
                <td><Pill tone={LISTING[l.status]![0]}>{LISTING[l.status]![1]}</Pill></td>
                <td>
                  {manage && (
                    <div className="flex flex-wrap justify-end gap-2">
                      {l.status !== 'published' && <ActionForm action={listingStatusAction.bind(null, slug)} submit="Put live" hidden={{ id: l.id, status: 'published' }} testId="publish-listing" />}
                      {l.status === 'published' && <ActionForm action={listingStatusAction.bind(null, slug)} submit="Close" variant="secondary" hidden={{ id: l.id, status: 'closed' }} confirm="Close this listing? It leaves your rentals page." />}
                      <Panel label="Edit" title={`Edit ${l.headline}`} action={saveListingAction.bind(null, slug)} submit="Save" hidden={{ id: l.id }} variant="secondary" plus={false}>
                        <ListingFields units={units} l={l} />
                      </Panel>
                      <Panel label="Photos" title={`Photos for ${l.headline}`} sub="JPEG, PNG or WebP. Up to 12. Anyone with the listing link sees them." action={listingPhotoAction.bind(null, slug)} submit="Add photo" hidden={{ id: l.id }} variant="secondary" plus={false}>
                        <FilePick name="file" label="Photo" button="Choose a photo" accept="image/jpeg,image/png,image/webp" required photo />
                      </Panel>
                    </div>
                  )}
                  {manage && l.photos.length > 0 && (
                    <div className="mt-2 flex flex-wrap justify-end gap-2">
                      {l.photos.map((p) => (
                        <div key={p} className="flex flex-col items-center gap-1">
                          <img src={`/api/files/${ctx.tenant.id}/${p}`} alt="" className="h-12 w-16 rounded object-cover" />
                          <ActionForm action={removeListingPhotoAction.bind(null, slug)} submit="Remove" variant="ghost" hidden={{ id: l.id, fileId: p }} />
                        </div>
                      ))}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-0" data-testid="leasing-leases">
        <div className="p-5 pb-2"><CardHeader title="New leases" sub="Send each one to sign, then work through the move-in checklist." /></div>
        {leases.length === 0 ? <EmptyState title="No new leases" /> : (
          <Table head={['Lease', 'Property', 'Starts', 'Signed', 'Moved in']}>
            {leases.map((l) => (
              <tr key={l.id} data-testid="leasing-lease-row">
                <td><Link href={`/${slug}/leasing/leases/${l.id}`} className="font-semibold text-accent-text hover:underline">{l.tenant}</Link><span className="block text-xs text-fg-3">{l.number}</span></td>
                <td>{l.property}</td>
                <td className="whitespace-nowrap">{l.starts}</td>
                <td>{l.signed ? <Pill tone="success">Signed</Pill> : <Pill tone="warning">Not yet</Pill>}</td>
                <td>{l.moved_in ? <Pill tone="success">Done</Pill> : <Pill tone="neutral">Open</Pill>}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-5" data-testid="disclosures">
        <CardHeader title="Disclosures" sub="Applicants tick each application disclosure; tenants tick each lease disclosure when they sign. Changing the wording makes a new version; what each person ticked is kept." />
        {disclosures.some((d) => d.starter && d.active) && (
          <Notice kind="warning" className="mt-3">Some disclosures still use our starter wording. It is not legal advice: have your attorney check each one, then open it and press Save to make it yours.</Notice>
        )}
        <div className="mt-3 flex flex-col gap-2">
          {disclosures.map((d) => (
            <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle p-3 text-sm" data-testid="disclosure-row">
              <span>
                <span className="font-semibold">{d.title}</span>
                <span className="block text-xs text-fg-3">{d.stage === 'application' ? 'When applying' : 'When signing the lease'} · version {d.version}{d.active ? '' : ' · off'}</span>
                {d.starter && <Pill tone="warning">Starter wording, not reviewed</Pill>}
              </span>
              {admin && (
                <Panel label="Edit" title={`Edit ${d.title}`} action={saveDisclosureAction.bind(null, slug)} submit="Save" hidden={{ id: d.id, stage: d.stage }} variant="secondary" plus={false}>
                  <Text label="Title" name="title" defaultValue={d.title} />
                  <label className="flex flex-col gap-1 text-sm font-semibold">Wording
                    <textarea name="body" rows={10} defaultValue={d.body} className="rounded-lg border border-subtle bg-surface px-3 py-2 font-normal" />
                  </label>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={d.active} /> Show it</label>
                </Panel>
              )}
            </div>
          ))}
          {admin && (
            <div>
              <Panel label="Add a disclosure" title="Add a disclosure" action={saveDisclosureAction.bind(null, slug)} submit="Add" variant="secondary">
                <Choose label="When" name="stage" defaultValue="lease"><option value="application">When applying</option><option value="lease">When signing the lease</option></Choose>
                <Text label="Title" name="title" />
                <label className="flex flex-col gap-1 text-sm font-semibold">Wording
                  <textarea name="body" rows={10} required className="rounded-lg border border-subtle bg-surface px-3 py-2 font-normal" />
                </label>
                <input type="hidden" name="active" value="on" />
              </Panel>
            </div>
          )}
        </div>
      </Card>
    </Page>
  );
}
