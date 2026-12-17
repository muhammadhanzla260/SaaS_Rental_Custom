import Link from 'next/link';
import { notFound } from 'next/navigation';
import { leadFile } from '@rental/property/server';
import { Card, CardHeader, EmptyState, PageTitle, Pill } from '@/components/kit/core';
import { addCompAction, issueProposalAction, leadIabsAction, removeCompAction, saveLeadContactAction, saveLeadDetailsAction } from '@/server/actions/operations';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../../action-form';
import { Panel } from '../../panel';
import { Choose, dollars, Page, Table, Text, usd } from '../../ui';

export const metadata = { title: 'Owner lead' };
const STAGE: Record<string, string> = { inquiry: 'Inquiry', consultation: 'Consultation', proposal: 'Proposal sent', signed: 'Signed', lost: 'Lost' };

export default async function OwnerLeadPage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const ctx = await pageContext(slug, 'property.view');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const l = await leadFile(db, ctx.tenant.id, id);
  if (!l) notFound();
  const manage = ctx.can('property.manage');
  const rec = l.recommendation;
  const hidden = { id };

  return (
    <Page>
      <Link href={`/${slug}/property/owner-leads`} className="text-sm font-semibold text-accent-text hover:underline">← Owner leads</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageTitle title={l.name} sub={[l.propertyAddress, l.email, l.phone].filter(Boolean).join(' · ') || undefined} />
        <Pill tone={l.stage === 'signed' ? 'success' : l.stage === 'lost' ? 'danger' : 'info'}>{STAGE[l.stage] ?? l.stage}</Pill>
      </div>

      {manage && (
        <Card className="flex flex-col gap-3 p-5" data-testid="lead-contact">
          <CardHeader title="Contact details" sub="Fix a wrong name, email or phone here. The phone must be valid before the agreement can be signed." />
          <ActionForm action={saveLeadContactAction.bind(null, slug)} submit="Save contact details" variant="secondary" hidden={hidden} className="flex flex-wrap items-end gap-3" testId="save-lead-contact">
            <Text label="Name" name="name" defaultValue={l.name} />
            <Text label="Email" name="email" type="email" required={false} defaultValue={l.email ?? ''} />
            <Text label="Phone" name="phone" type="tel" required={false} defaultValue={l.phone ?? ''} />
            <Text label="Property address" name="propertyAddress" required={false} defaultValue={l.propertyAddress ?? ''} />
          </ActionForm>
        </Card>
      )}

      <Card className="flex flex-col gap-3 p-5" data-testid="lead-details">
        <CardHeader title="The home" sub="Size drives the rent recommendation; the make-ready estimate goes on the proposal." />
        <p className="text-sm">{[l.beds && `${Number(l.beds)} bed`, l.baths && `${Number(l.baths)} bath`, l.sqft && `${l.sqft} sq ft`].filter(Boolean).join(' · ') || 'Size not recorded'}
          {l.makeReady !== null && ` · make-ready about ${usd(l.makeReady)}`}{l.makeReadyDays !== null && ` over ${l.makeReadyDays} days`}{l.makeReadyNote && ` · ${l.makeReadyNote}`}</p>
        {manage && (
          <ActionForm action={saveLeadDetailsAction.bind(null, slug)} submit="Save" variant="secondary" hidden={hidden} className="flex flex-wrap items-end gap-3" testId="save-lead-details">
            <Text label="Beds" name="beds" inputMode="decimal" required={false} defaultValue={l.beds ?? undefined} />
            <Text label="Baths" name="baths" inputMode="decimal" required={false} defaultValue={l.baths ?? undefined} />
            <Text label="Square feet" name="sqft" inputMode="numeric" required={false} defaultValue={l.sqft ?? undefined} />
            <Text label="Make-ready estimate $" name="makeReady" inputMode="decimal" required={false} defaultValue={l.makeReady ? dollars(l.makeReady) : undefined} />
            <Text label="Make-ready days" name="makeReadyDays" inputMode="numeric" required={false} defaultValue={l.makeReadyDays ?? undefined} />
            <Text label="What needs doing" name="makeReadyNote" required={false} defaultValue={l.makeReadyNote ?? ''} />
          </ActionForm>
        )}
      </Card>

      <Card className="p-0" data-testid="lead-comps">
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-2">
          <CardHeader title={`Comparable rents (${l.comps.length})`} sub="Homes nearby that leased recently (or are listed). Three or more leased comps give the most reliable figure." />
          {manage && (
            <Panel label="Add a comp" title="Add a comparable home" action={addCompAction.bind(null, slug)} submit="Add" hidden={hidden} testId="add-comp">
              <Text label="Address" name="address" />
              <Text label="Rent $" name="rent" inputMode="decimal" />
              <Text label="Beds" name="beds" inputMode="decimal" required={false} />
              <Text label="Baths" name="baths" inputMode="decimal" required={false} />
              <Text label="Square feet" name="sqft" inputMode="numeric" required={false} />
              <Choose label="Status" name="status" defaultValue="leased"><option value="leased">Leased</option><option value="listed">Listed (asking)</option></Choose>
              <Text label="Source" name="source" required={false} placeholder="MLS, Zillow, HAR…" />
              <Text label="Seen on" name="seenOn" type="date" required={false} />
            </Panel>
          )}
        </div>
        {l.comps.length === 0 ? <EmptyState title="No comps yet" /> : (
          <Table head={['Address', 'Size', 'Rent', 'Status', 'Source', '']}>
            {l.comps.map((c) => (
              <tr key={c.id}>
                <td>{c.address}</td>
                <td>{[c.beds && `${Number(c.beds)} bd`, c.baths && `${Number(c.baths)} ba`, c.sqft && `${c.sqft} ft²`].filter(Boolean).join(' · ') || '-'}</td>
                <td className="mono">{usd(c.rent)}</td>
                <td>{c.status === 'leased' ? 'Leased' : 'Listed'}</td>
                <td>{c.source ?? '-'} · {c.seenOn}</td>
                <td>{manage && <ActionForm action={removeCompAction.bind(null, slug)} submit="Remove" variant="ghost" hidden={{ compId: c.id }} />}</td>
              </tr>
            ))}
          </Table>
        )}
        <div className="p-5 text-sm" data-testid="recommendation">
          {rec ? <><span className="font-semibold">Recommended rent {usd(rec.rentMinor)}</span>{rec.lowMinor !== rec.highMinor && <> (range {usd(rec.lowMinor)} to {usd(rec.highMinor)})</>}, from the {rec.basis}.
            {rec.comps < 3 && <span className="mt-1 block font-semibold text-warning" data-testid="few-comps">Only {rec.comps} comparable home{rec.comps === 1 ? '' : 's'}: add {3 - rec.comps} more before relying on this figure.</span>}</>
            : 'Add comparable homes to get a recommended rent.'}
        </div>
      </Card>

      <Card className="flex flex-wrap items-center justify-between gap-3 p-5" data-testid="lead-iabs">
        <CardHeader title="Information About Brokerage Services (IABS)" sub="TREC requires it at the first substantive talk about a property. Recorded on the notice log too." />
        {l.iabsGivenAt ? <Pill tone="success">Given {l.iabsGivenAt}</Pill> : manage && (
          <ActionForm action={leadIabsAction.bind(null, slug)} submit="Record IABS given" variant="secondary" hidden={hidden} className="flex items-end gap-3" testId="lead-iabs-form">
            <Choose label="How" name="method" defaultValue="email"><option value="email">Email</option><option value="in_person">In person</option><option value="website">Website link</option><option value="mail">Mail</option></Choose>
          </ActionForm>
        )}
      </Card>

      <Card className="flex flex-col gap-3 p-5" data-testid="lead-proposal">
        {!l.iabsGivenAt && <p className="text-sm font-semibold text-warning">Give the IABS (above) before or with the proposal.</p>}
        <CardHeader title="Proposal" sub="A PDF with the recommended rent, comps, make-ready estimate and your current fee schedule." />
        {l.proposal ? (
          <p className="text-sm">Made {l.proposal.date}{l.proposal.rentMinor ? ` at ${usd(l.proposal.rentMinor)}` : ''}{l.proposal.sentVia ? ` · ${l.proposal.sentVia === 'in_person' ? 'given in person' : `sent by ${l.proposal.sentVia}`} on ${l.proposal.sentOn}` : ' · not recorded as sent'}
            {l.proposalFileId && <> · <a href={`/${slug}/property/owner-leads/${id}/proposal`} className="text-accent-text hover:underline" target="_blank">Open PDF</a></>}</p>
        ) : <p className="text-sm text-fg-3">No proposal yet.</p>}
        {manage && (
          <ActionForm action={issueProposalAction.bind(null, slug)} submit={l.proposal ? 'Make a new proposal' : 'Make the proposal'} hidden={hidden} className="flex flex-wrap items-end gap-3" testId="issue-proposal">
            <Text label="Rent to propose $" name="rent" inputMode="decimal" required={false} defaultValue={rec ? dollars(rec.rentMinor) : undefined} hint="Blank uses the recommendation." />
            <Choose label="Sent" name="sentVia" defaultValue=""><option value="">Not yet (just make it)</option><option value="email">By email</option><option value="in_person">In person</option><option value="mail">By mail</option></Choose>
          </ActionForm>
        )}
      </Card>

      {l.notes && <Card className="p-5 text-sm whitespace-pre-line"><CardHeader title="Notes" />{l.notes}</Card>}
    </Page>
  );
}
