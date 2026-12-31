import Link from 'next/link';
import { notFound } from 'next/navigation';
import { listOwnerClients } from '@rental/property/server';
import { Card, CardHeader, LinkButton, PageTitle, Pill } from '@rental/ui';
import { ownerLeadNotesAction, referralAskedAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../../action-form';
import { Panel } from '../../panel';
import { Page, usd } from '../../ui';
import { HOME } from '../labels';
import { FormsSection } from '../../forms-section';

export const metadata = { title: 'Client' };

export default async function ClientPage({ params }: { params: Promise<{ tenant: string; partyId: string }> }) {
  const { tenant: slug, partyId } = await params;
  const ctx = await pageContext(slug, 'property.view');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(partyId)) notFound();
  const [c] = await listOwnerClients(db, ctx.tenant.id, partyId);
  if (!c) notFound();
  const manage = ctx.can('property.manage');
  const referral = c.agreements.find((a) => a.referralDue);

  return (
    <Page>
      <Link href={`/${slug}/clients`} className="text-sm font-semibold text-accent-text hover:underline">← Clients</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageTitle title={c.name} sub={[c.phone, c.email].filter(Boolean).join(' · ') || undefined} />
        <Pill tone="success">{c.signedAt ? `Client since ${c.signedAt}` : 'Client'}</Pill>
      </div>

      {(Number(c.reserveDue) > 0 || Number(c.otherDue) > 0) && (
        <Card className="flex flex-wrap items-center justify-between gap-3 p-5" data-testid="client-due">
          <CardHeader title={Number(c.reserveDue) > 0 ? `Repair reserve not paid: ${usd(c.reserveDue)}` : `Asked to pay: ${usd(c.otherDue)}`} sub="They have a private link to pay online. Copy it, or record a check, on Bills." />
          <LinkButton href={`/${slug}/bills`} variant="primary">Open Bills</LinkButton>
        </Card>
      )}

      <Card className="p-0" data-testid="client-homes">
        <div className="p-5 pb-2"><CardHeader title={`Homes (${c.homes.length})`} /></div>
        {c.homes.length === 0 ? <p className="px-5 pb-5 text-sm">No home added yet. <Link href={`/${slug}/properties?new=property`} className="font-semibold text-accent-text hover:underline">Add their home</Link></p> : (
          <ul className="divide-y divide-subtle">
            {c.homes.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-sm">
                <div><p className="font-semibold">{h.name}</p><p className="text-fg-3">{h.address}{h.tenant && ` · tenant ${h.tenant}`}</p></div>
                <div className="flex flex-wrap items-center gap-3"><Pill tone={HOME[h.status][1]}>{HOME[h.status][0]}</Pill>
                  {h.status === 'setup' && h.checklistId ? <LinkButton href={`/${slug}/onboarding/${h.checklistId}`} variant="secondary">See what is left</LinkButton>
                    : <LinkButton href={h.status === 'vacant' ? `/${slug}/leasing` : `/${slug}/properties`} variant="secondary">{h.status === 'vacant' ? 'Find a tenant' : 'See the home'}</LinkButton>}</div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {/* An owner already on the books: a new listing agreement, a renewal, any owner form, for each home. */}
      {c.homes.map((h) => (
        <FormsSection key={h.id} slug={slug} tenantId={ctx.tenant.id} subject={{ type: 'property', id: h.id }} manage={manage} title={`Forms for ${h.name}`} testId="client-forms" />
      ))}

      <Card className="p-0" data-testid="client-agreements">
        <div className="p-5 pb-2"><CardHeader title="Agreements" sub="The signed agreement, with the photos and papers they sent." /></div>
        {c.agreements.length === 0 ? <p className="px-5 pb-5 text-sm text-fg-3">No agreement was signed in this system. Keep the paper copy under Documents.</p> : (
          <ul className="divide-y divide-subtle">
            {c.agreements.map((a) => (
              <li key={a.leadId} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-sm">
                <div className="min-w-0"><p className="font-semibold">{a.address ?? 'No address'}</p><p className="text-fg-3">Signed {a.signedAt}</p>{a.notes && <p className="mt-1 whitespace-pre-line">{a.notes}</p>}</div>
                <div className="flex flex-wrap gap-2">
                  {manage && <Panel label="Notes" title={`Notes on ${c.name}`} action={ownerLeadNotesAction.bind(null, slug)} submit="Save notes" hidden={{ id: a.leadId }} variant="secondary" plus={false}>
                    <label className="flex flex-col gap-1 text-sm">Notes<textarea name="notes" rows={6} defaultValue={a.notes ?? ''} className="rounded-md border border-line p-2" /></label>
                  </Panel>}
                  <LinkButton href={`/${slug}/owner-leads/${a.leadId}`} variant="secondary">See agreement</LinkButton>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {referral && manage && (
        <Card className="flex flex-wrap items-center justify-between gap-3 p-5" data-testid="referrals">
          <CardHeader title="Time to ask for a referral" sub="They had their first statement or a new lease. Ask if they know another owner." />
          <ActionForm action={referralAskedAction.bind(null, slug)} submit="I asked" variant="secondary" hidden={{ id: referral.leadId }} />
        </Card>
      )}
    </Page>
  );
}
