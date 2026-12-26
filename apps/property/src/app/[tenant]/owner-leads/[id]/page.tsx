import type * as React from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { leadAgreement, leadFile, listDocuments, PLACEHOLDER_MARK, workspaceSettings } from '@rental/property/server';
import { P } from '@rental/property';
import { Card, CardHeader, EmptyState, LinkButton, Notice, PageTitle, Pill } from '@rental/ui';
import { addCompAction, issueProposalAction, leadIabsAction, removeCompAction, sendAgreementAction, saveLeadContactAction, saveLeadDetailsAction } from '@/server/actions/operations';
import { moveOwnerLeadAction, ownerLeadNotesAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../../action-form';
import { DocumentsTable, UploadDocument } from '../../documents-table';
import { FormsSection } from '../../forms-section';
import { CopyLink } from './copy-link';
import { Panel } from '../../panel';
import { Choose, dollars, Page, Table, Text, usd } from '../../ui';

/** Sending and the last signature fill and lock every PDF; a big packet takes tens of seconds (QA AC-F-02). */
export const maxDuration = 60;
export const metadata = { title: 'Owner lead' };
const STAGE: Record<string, string> = { inquiry: 'New', consultation: 'Met', proposal: 'Proposal sent', signed: 'Client', lost: 'Lost' };

export default async function OwnerLeadPage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const ctx = await pageContext(slug, 'property.view');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const [l, settings] = await Promise.all([leadFile(db, ctx.tenant.id, id), workspaceSettings(db, ctx.tenant.id)]);
  if (!l) notFound();
  const su = l.setup ?? {};
  const manage = ctx.can('property.manage');
  const rec = l.recommendation;
  const hidden = { id };
  const [docs, ag] = await Promise.all([listDocuments(db, ctx.tenant.id, { subjectType: 'owner_lead', subjectId: id }), leadAgreement(db, ctx.tenant.id, id)]);
  const deciding = !['signed', 'lost'].includes(l.stage);
  const missing = [!l.email && 'email', !l.propertyAddress && 'street'].filter(Boolean).join(' and ');

  return (
    <Page>
      <Link href={`/${slug}/${l.stage === 'signed' ? 'clients' : 'owner-leads'}`} className="text-sm font-semibold text-accent-text hover:underline">← {l.stage === 'signed' ? 'Clients' : 'Owner leads'}</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageTitle title={l.name} sub={[l.propertyAddress, l.email, l.phone].filter(Boolean).join(' · ') || undefined} />
        <Pill tone={l.stage === 'signed' ? 'success' : l.stage === 'lost' ? 'danger' : 'info'}>{STAGE[l.stage] ?? l.stage}</Pill>
      </div>

      {l.stage === 'signed' && (
        <Card className="flex flex-wrap items-center justify-between gap-3 p-5" data-testid="now-client">
          <CardHeader title="This owner signed and is now a client" sub="This page keeps the agreement and everything from before they signed." />
          <LinkButton href={l.ownerPartyId ? `/${slug}/clients/${l.ownerPartyId}` : `/${slug}/clients`} variant="primary">Open client page</LinkButton>
        </Card>
      )}

      {manage && l.stage !== 'signed' && (
        <div className="flex flex-wrap items-start gap-2" data-testid="lead-actions">
          {l.stage === 'inquiry' && <ActionForm action={moveOwnerLeadAction.bind(null, slug)} submit="I met or called them" variant="secondary" hidden={{ id, stage: 'consultation' }} />}
          {l.stage === 'lost' ? <ActionForm action={moveOwnerLeadAction.bind(null, slug)} submit="Reopen this lead" variant="secondary" hidden={{ id, stage: 'inquiry' }} /> : (
            <Panel label="Not going ahead" title={`Lost: ${l.name}`} sub="Why did the owner not go ahead?" action={moveOwnerLeadAction.bind(null, slug)} submit="Mark lost" hidden={{ id, stage: 'lost' }} variant="secondary" plus={false}>
              <Text label="Reason" name="lostReason" />
            </Panel>
          )}
          <Panel label="Notes" title={`Notes on ${l.name}`} action={ownerLeadNotesAction.bind(null, slug)} submit="Save notes" hidden={hidden} variant="secondary" plus={false}>
            <label className="flex flex-col gap-1 text-sm">Notes<textarea name="notes" rows={6} defaultValue={l.notes ?? ''} className="rounded-md border border-line p-2" /></label>
          </Panel>
        </div>
      )}
      {l.notes && <Card className="p-5 text-sm whitespace-pre-line"><CardHeader title="Notes" />{l.notes}</Card>}

      <Card id="proposal" className="flex flex-col gap-4 p-5" data-testid="lead-proposal">
        <CardHeader title="Proposal and agreement" sub="Send one link. The owner reads it and signs or says no, and this page updates by itself." />
        {ag && ag.status !== 'void' && (
          <ol className="flex flex-col gap-2 text-sm" data-testid="agreement-track">
            <Step done>Sent {ag.sentAt} to {l.email}{ag.mail === 'failed' ? ': the email could not be delivered, so copy the link below and send it yourself' : ag.mail === 'queued' ? ' (email goes out within a minute)' : ''}</Step>
            <Step done={!!ag.viewedAt}>{ag.viewedAt ? `Opened by the owner ${ag.viewedAt}` : 'Not opened yet'}</Step>
            {ag.status === 'signed' ? <Step done>Signed by {ag.signer}{ag.signerTitle ? ` (${ag.signerTitle})` : ''} {ag.signedAt}</Step>
              : ag.status === 'declined' ? <Step done>Said no {ag.declinedAt}: {ag.declineReason}</Step>
              : ag.expired ? <Step>The link ran out on {ag.expiresOn}: send a new one</Step>
              : <Step>Waiting for an answer. We remind the owner after 3 and 10 days; the link works until {ag.expiresOn}</Step>}
          </ol>
        )}
        {ag?.link && <CopyLink url={ag.link} />}
        {l.stage === 'signed' && (
          <p className="text-sm">Next steps: <Link href={`/${slug}/onboarding`} className="font-semibold text-accent-text hover:underline">onboarding</Link>, <Link href={`/${slug}/bills`} className="font-semibold text-accent-text hover:underline">repair reserve</Link>, <Link href={`/${slug}/properties`} className="font-semibold text-accent-text hover:underline">the home</Link>.</p>
        )}
        {manage && deciding && (missing ? <p className="text-sm font-semibold text-warning">Add the owner&apos;s {missing} below, then you can send the proposal.</p> : String(settings[P.ownerAgreementText.key] ?? '').includes(PLACEHOLDER_MARK) ? (
          // Said before the click, with the way to fix it, as on the lease side (QA DR-R05).
          <div data-testid="agreement-wording-pending"><Notice kind="warning">
            <span className="block font-semibold">Before you send a proposal: put in your management agreement</span>
            It still has the starting wording. Have your lawyer approve it, then paste the final wording in Settings.
            <Link href={`/${slug}/settings#signing-up-owners`} className="mt-2 inline-flex min-h-11 items-center rounded-md bg-accent px-3 font-semibold text-white">Open the agreement wording</Link>
          </Notice></div>
        ) : (
          <ActionForm action={sendAgreementAction.bind(null, slug)} submit={ag?.link ? 'Send a new link' : 'Email proposal to sign'} variant={ag?.link ? 'secondary' : 'primary'} size="md" hidden={hidden} className="flex flex-wrap items-end gap-3" testId="send-agreement"
            confirm={ag?.link ? 'Send a new link? The one the owner has now stops working.' : `Email the proposal and agreement to ${l.email}?`}>
            <Text label="Rent to propose $" name="rent" inputMode="decimal" required={false} defaultValue={l.proposal?.rentMinor ? dollars(l.proposal.rentMinor) : rec ? dollars(rec.rentMinor) : undefined} hint="Blank uses the recommendation." />
          </ActionForm>
        ))}
        {!l.iabsGivenAt && deciding && <p className="text-sm text-warning">The IABS notice is not recorded yet. Add its link once in Settings and it goes out with every proposal, or record it below.</p>}
        {l.proposal && <p className="text-sm text-fg-3">Latest document: {l.proposal.date}{l.proposal.rentMinor ? ` at ${usd(l.proposal.rentMinor)}` : ''}{l.proposalFileId && <> · <a href={`/${slug}/owner-leads/${id}/proposal`} className="font-semibold text-accent-text hover:underline" target="_blank">Open PDF</a></>}</p>}
        {manage && deciding && (
          <details className="rounded-lg border border-subtle p-3 text-sm" data-testid="by-hand">
            <summary className="cursor-pointer font-semibold">Do it by hand instead (paper, or in person)</summary>
            <div className="mt-3 flex flex-col gap-4">
              <ActionForm action={issueProposalAction.bind(null, slug)} submit={l.proposal ? 'Make a new PDF' : 'Make the PDF'} variant="secondary" hidden={hidden} className="flex flex-wrap items-end gap-3" testId="issue-proposal">
                <Text id="hand-rent" label="Rent to propose $" name="rent" inputMode="decimal" required={false} defaultValue={rec ? dollars(rec.rentMinor) : undefined} />
                <Choose label="Sent" name="sentVia" defaultValue=""><option value="">Not yet (just make it)</option><option value="email">By email</option><option value="in_person">In person</option><option value="mail">By mail</option></Choose>
              </ActionForm>
              <ActionForm action={moveOwnerLeadAction.bind(null, slug)} submit="Agreement signed" variant="secondary" hidden={{ id, stage: 'signed' }} confirm={`Record that ${l.name} signed the management agreement? This adds the owner and the home, and starts the next steps.`} testId="hand-signed" />
            </div>
          </details>
        )}
      </Card>

      <FormsSection slug={slug} tenantId={ctx.tenant.id} subject={{ type: 'owner_lead', id }} manage={manage} title="Forms to sign" />

      {manage && (
        <Card className="flex flex-col gap-3 p-5" data-testid="lead-contact">
          <CardHeader title="Contact and property" sub="Fix a wrong name, email or phone here. The phone must be valid before the agreement can be signed. When the agreement is signed, the property below is added automatically." />
          <ActionForm action={saveLeadContactAction.bind(null, slug)} submit="Save" variant="secondary" hidden={hidden} className="flex flex-wrap items-end gap-3" testId="save-lead-contact">
            <Text label="Name" name="name" defaultValue={l.name} />
            <Text label="Email" name="email" type="email" required={false} defaultValue={l.email ?? ''} />
            <Text label="Phone" name="phone" type="tel" required={false} defaultValue={l.phone ?? ''} />
            <Text label="Street" name="propertyAddress" required={false} defaultValue={l.propertyAddress ?? ''} />
            <Text label="Property name" name="propertyName" required={false} defaultValue={su.name ?? ''} placeholder="Defaults to the street" />
            <Text label="Short code" name="code" maxLength={20} required={false} defaultValue={su.code ?? ''} placeholder="Made for you" />
            <Text label="City" name="city" required={false} defaultValue={su.city ?? 'San Antonio'} />
            <Text label="State" name="region" maxLength={2} required={false} defaultValue={su.region ?? 'TX'} />
            <Choose label="What it is" name="use" defaultValue={su.use ?? ''} required><option value="" disabled>Choose…</option><option value="residential">Residential (a home)</option><option value="commercial">Commercial (office, retail, warehouse)</option></Choose>
            <Text label="Your fee %" name="fee" inputMode="decimal" required={false} defaultValue={String((su.feeBp ?? (settings[P.managementBp.key] as number)) / 100)} />
            <Text label="Minimum fee $" name="minimum" inputMode="decimal" required={false} defaultValue={dollars(su.minimumMinor ?? (settings[P.minimumFeeMinor.key] as number))} />
            <Text label="Repair reserve $" name="reserve" inputMode="decimal" required={false} defaultValue={dollars(su.reserveMinor ?? (settings[P.reserveMinor.key] as number))} />
          </ActionForm>
          {su.propertyId && <p className="text-sm">Property added: <Link href={`/${slug}/properties`} className="font-semibold text-accent-text hover:underline">see it under Properties</Link></p>}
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

      <Card className="p-0" data-testid="lead-files">
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-2">
          <CardHeader title={`Photos and documents (${docs.length})`} sub="Sent by the owner with the inquiry, or added by you. Only your team sees these, unless the approver adds the photos to the public listing." />
          {manage && <UploadDocument slug={slug} subject={{ type: 'owner_lead', id, name: l.name }} variant="secondary" />}
        </div>
        <DocumentsTable slug={slug} docs={docs} manage={manage} showSubject={false} empty="No files yet" />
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

    </Page>
  );
}

function Step({ done = false, children }: { done?: boolean; children: React.ReactNode }) {
  return <li className="flex items-start gap-2"><span aria-hidden className={done ? 'font-bold text-success-fg' : 'text-fg-3'}>{done ? '✓' : '○'}</span><span className={done ? '' : 'text-fg-2'}>{children}</span></li>;
}
