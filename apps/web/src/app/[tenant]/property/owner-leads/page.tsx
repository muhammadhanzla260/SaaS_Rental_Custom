import Link from 'next/link';
import { LEAD_SOURCE_LABELS, LEAD_SOURCES, LEAD_STAGE_LABELS, listOwnerLeads, type OwnerLead } from '@rental/property/server';
import { Card, CardHeader, EmptyState, PageTitle, Pill } from '@/components/kit/core';
import { createOwnerLeadAction, moveOwnerLeadAction, ownerLeadNotesAction, referralAskedAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Panel } from '../panel';
import { Choose, Page, Text, dollars, usd } from '../ui';

export const metadata = { title: 'Owner leads' };

const OPEN = ['inquiry', 'consultation', 'proposal'] as const;
const NEXT: Record<(typeof OPEN)[number], [string, string]> = {
  inquiry: ['consultation', 'Consultation held'],
  consultation: ['proposal', 'Proposal sent'],
  proposal: ['signed', 'Agreement signed'],
};

function LeadCard({ slug, l, manage }: { slug: string; l: OwnerLead; manage: boolean }) {
  const id = { id: l.id };
  const open = (OPEN as readonly string[]).includes(l.stage);
  return (
    <div className="flex flex-col gap-2 rounded-md border border-line p-3 text-sm" data-testid="lead">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href={`/${slug}/property/owner-leads/${l.id}`} className="font-medium text-accent-text hover:underline">{l.name}</Link>
        <Pill tone="neutral">{LEAD_SOURCE_LABELS[l.source as keyof typeof LEAD_SOURCE_LABELS] ?? l.source}</Pill>
      </div>
      <p className="text-fg-3">
        {[l.propertyAddress, l.homes > 1 ? `${l.homes} homes` : null, l.rentEstimate ? `rent about ${usd(l.rentEstimate)}` : null].filter(Boolean).join(' · ') || 'No address yet'}
      </p>
      <p className="text-xs text-fg-3">{[l.email, l.phone].filter(Boolean).join(' · ')}{l.referredBy && ` · referred by ${l.referredBy}`}</p>
      <p className="text-xs text-fg-3">In {l.createdAt}{l.consultationAt && ` · met ${l.consultationAt}`}{l.proposalAt && ` · proposal ${l.proposalAt}`}{l.signedAt && ` · signed ${l.signedAt}`}{l.lostAt && ` · lost ${l.lostAt}: ${l.lostReason}`}</p>
      {l.notes && <p className="whitespace-pre-line">{l.notes}</p>}
      {manage && (
        <div className="flex flex-wrap gap-2">
          {open && (() => {
            const [stage, label] = NEXT[l.stage as (typeof OPEN)[number]];
            return stage === 'proposal' ? (
              <Panel label={label} title={`Proposal for ${l.name}`} sub="Send the proposal and fee schedule, then record it here." action={moveOwnerLeadAction.bind(null, slug)} submit="Mark proposal sent" hidden={{ ...id, stage }} variant="secondary" plus={false}>
                <Text label="Rent estimate $" name="rentEstimate" inputMode="decimal" required={false} defaultValue={l.rentEstimate ? dollars(l.rentEstimate) : undefined} />
              </Panel>
            ) : (
              <ActionForm action={moveOwnerLeadAction.bind(null, slug)} submit={label} variant="secondary" hidden={{ ...id, stage }}
                confirm={stage === 'signed' ? `Record that ${l.name} signed the management agreement? This adds them as an owner.` : undefined} />
            );
          })()}
          {open && (
            <Panel label="Lost" title={`Lost: ${l.name}`} sub="Why did the owner not go ahead?" action={moveOwnerLeadAction.bind(null, slug)} submit="Mark lost" hidden={{ ...id, stage: 'lost' }} variant="secondary" plus={false}>
              <Text label="Reason" name="lostReason" />
            </Panel>
          )}
          {l.stage === 'lost' && <ActionForm action={moveOwnerLeadAction.bind(null, slug)} submit="Reopen" variant="ghost" hidden={{ ...id, stage: 'inquiry' }} />}
          {l.referralDue && <ActionForm action={referralAskedAction.bind(null, slug)} submit="Referral asked" variant="secondary" hidden={id} />}
          <Panel label="Notes" title={`Notes on ${l.name}`} action={ownerLeadNotesAction.bind(null, slug)} submit="Save notes" hidden={id} variant="secondary" plus={false}>
            <label className="flex flex-col gap-1 text-sm">Notes<textarea name="notes" rows={6} defaultValue={l.notes ?? ''} className="rounded-md border border-line p-2" /></label>
          </Panel>
        </div>
      )}
    </div>
  );
}

export default async function OwnerLeadsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const leads = await listOwnerLeads(db, ctx.tenant.id);
  const manage = ctx.can('property.manage');
  const signed = leads.filter((l) => l.stage === 'signed');
  const lost = leads.filter((l) => l.stage === 'lost');
  const referrals = signed.filter((l) => l.referralDue);
  const decided = signed.length + lost.length;

  return (
    <Page>
      <PageTitle title="Owner leads" sub="Every owner who asks about management, from the first call to a signed agreement." />
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {manage && (
          <Panel label="Add a lead" title="Add an owner lead" action={createOwnerLeadAction.bind(null, slug)} submit="Add lead" testId="lead-form">
            <Text label="Owner name" name="name" />
            <Text label="Email" name="email" type="email" required={false} />
            <Text label="Phone" name="phone" type="tel" required={false} />
            <Text label="Property address" name="propertyAddress" required={false} />
            <Text label="Number of homes" name="homes" inputMode="numeric" defaultValue="1" />
            <Choose label="Where the lead came from" name="source" defaultValue="agent">
              {LEAD_SOURCES.map((s) => <option key={s} value={s}>{LEAD_SOURCE_LABELS[s]}</option>)}
            </Choose>
            <Text label="Referred by" name="referredBy" required={false} />
            <Text label="Rent estimate $" name="rentEstimate" inputMode="decimal" required={false} />
            <Text label="Notes (goals, occupancy, known repairs)" name="notes" required={false} />
          </Panel>
        )}
        <span className="text-fg-3">Public inquiry form: <Link href={`/rentals/${slug}/owners`} className="text-accent-text hover:underline" target="_blank">/rentals/{slug}/owners</Link></span>
        <span className="text-fg-3">Signed {signed.length} of {decided} decided{decided ? ` (${Math.round((signed.length / decided) * 100)}%)` : ''}</span>
      </div>

      {referrals.length > 0 && (
        <Card className="p-5" data-testid="referrals">
          <CardHeader title="Time to ask for a referral" sub="These owners had their first statement or a new lease. Ask if they know another owner." />
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">{referrals.map((l) => <LeadCard key={l.id} slug={slug} l={l} manage={manage} />)}</div>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3" data-testid="pipeline">
        {OPEN.map((stage) => {
          const list = leads.filter((l) => l.stage === stage);
          return (
            <Card key={stage} className="flex flex-col gap-3 p-4">
              <CardHeader title={`${LEAD_STAGE_LABELS[stage]} (${list.length})`} />
              {list.length === 0 ? <p className="text-sm text-fg-3">None</p> : list.map((l) => <LeadCard key={l.id} slug={slug} l={l} manage={manage} />)}
            </Card>
          );
        })}
      </div>

      <Card className="flex flex-col gap-3 p-4">
        <CardHeader title={`Signed (${signed.length}) and lost (${lost.length})`} sub="Signed owners are on file: pick them when you add their property." />
        {signed.length + lost.length === 0 ? <EmptyState title="Nothing decided yet" /> : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">{[...signed, ...lost].map((l) => <LeadCard key={l.id} slug={slug} l={l} manage={manage} />)}</div>
        )}
      </Card>
    </Page>
  );
}
