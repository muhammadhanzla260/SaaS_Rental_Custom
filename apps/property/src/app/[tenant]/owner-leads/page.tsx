import Link from 'next/link';
import { LEAD_SOURCE_LABELS, LEAD_SOURCES, listOwnerClients, listOwnerLeads, type OwnerLead } from '@rental/property/server';
import { Card, EmptyState, LinkButton, PageTitle, Pill, type Tone } from '@rental/ui';
import { createOwnerLeadAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { OwnerTabs, StatusChips } from '../owner-tabs';
import { Panel } from '../panel';
import { Choose, ListSearch, Page, Pager, Text, usd } from '../ui';

export const metadata = { title: 'Owner leads' };

const SIZE = 25;
const SHOW = { new: 'inquiry', met: 'consultation', sent: 'proposal', lost: 'lost' } as const;

/** One status, one line about it, and the one thing to do next. */
function state(l: OwnerLead): { tone: Tone; label: string; detail: string; next: string; primary?: boolean; hash?: string } {
  if (l.stage === 'lost') return { tone: 'neutral', label: 'Lost', detail: l.lostReason ?? '', next: 'View' };
  if (l.stage === 'proposal') {
    if (l.link === 'expired') return { tone: 'danger', label: 'Proposal sent', detail: 'The link ran out', next: 'Send a new link', primary: true, hash: '#proposal' };
    return { tone: 'warning', label: 'Proposal sent', detail: l.link === 'opened' ? 'They opened it, not signed yet' : l.link === 'sent' ? 'Not opened yet' : 'Waiting for their answer', next: 'View', hash: '#proposal' };
  }
  return l.stage === 'consultation'
    ? { tone: 'violet', label: 'Met', detail: `Spoke ${l.consultationAt ?? ''}`, next: 'Send proposal', primary: true, hash: '#proposal' }
    : { tone: 'info', label: 'New', detail: `Asked ${l.createdAt}`, next: 'Open', primary: true };
}

export default async function OwnerLeadsPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ show?: string; q?: string; page?: string }> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await pageContext(slug, 'property.view');
  const [all, clients] = await Promise.all([listOwnerLeads(db, ctx.tenant.id), listOwnerClients(db, ctx.tenant.id)]);
  const manage = ctx.can('property.manage');
  const open = all.filter((l) => l.stage !== 'signed' && l.stage !== 'lost');
  const of = (stage: string) => all.filter((l) => l.stage === stage);
  const show = sp.show && Object.hasOwn(SHOW, sp.show) ? (sp.show as keyof typeof SHOW) : '';
  const q = (sp.q ?? '').trim().slice(0, 100);
  const found = (show ? of(SHOW[show]) : open).filter((l) => !q || [l.name, l.email, l.phone, l.propertyAddress].some((v) => v?.toLowerCase().includes(q.toLowerCase())));
  const pages = Math.max(Math.ceil(found.length / SIZE), 1);
  const page = Math.min(Math.max(Math.trunc(Number(sp.page) || 1), 1), pages);
  const clientEmails = new Set(clients.map((c) => c.email?.toLowerCase()).filter(Boolean));
  const base = `/${slug}/owner-leads`;

  return (
    <Page>
      <PageTitle title="Owner leads" sub="Owners who have not signed yet. Once they sign, they move to Clients by themselves." actions={manage && (
        <Panel label="Add a lead" title="Add an owner lead" action={createOwnerLeadAction.bind(null, slug)} submit="Add lead" testId="lead-form">
          <Text label="Owner name" name="name" />
          <Text label="Email" name="email" type="email" required={false} />
          <Text label="Phone" name="phone" type="tel" required={false} />
          <Text label="Property street" name="propertyAddress" required={false} />
          <Text label="City" name="city" required={false} defaultValue="San Antonio" />
          <Text label="State" name="region" maxLength={2} required={false} defaultValue="TX" />
          <Choose label="What it is" name="use" defaultValue="" required><option value="" disabled>Choose…</option><option value="residential">Residential (a home)</option><option value="commercial">Commercial (office, retail, warehouse)</option></Choose>
          <Text label="Bedrooms" name="beds" inputMode="decimal" required={false} />
          <Text label="Bathrooms" name="baths" inputMode="decimal" required={false} />
          <Text label="Square feet" name="sqft" inputMode="numeric" required={false} />
          <Text label="Number of homes" name="homes" inputMode="numeric" defaultValue="1" />
          <Choose label="Where the lead came from" name="source" defaultValue="agent">
            {LEAD_SOURCES.map((s) => <option key={s} value={s}>{LEAD_SOURCE_LABELS[s]}</option>)}
          </Choose>
          <Text label="Referred by" name="referredBy" required={false} />
          <Text label="Rent estimate $" name="rentEstimate" inputMode="decimal" required={false} />
          <Text label="Notes (goals, occupancy, known repairs)" name="notes" required={false} />
        </Panel>
      )} />
      <OwnerTabs slug={slug} on="leads" leads={open.length} clients={clients.length} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <StatusChips base={base} on={show} items={[
          { id: '', label: 'All open', count: open.length }, { id: 'new', label: 'New', count: of('inquiry').length }, { id: 'met', label: 'Met', count: of('consultation').length },
          { id: 'sent', label: 'Proposal sent', count: of('proposal').length }, { id: 'lost', label: 'Lost', count: of('lost').length },
        ]} />
        <ListSearch base={base} name="q" value={q} placeholder="Name, street or email" keep={{ show: show || undefined }} testId="lead-search" />
      </div>

      <Card className="p-0" data-testid="lead-list">
        {found.length === 0 ? <EmptyState title={q ? 'Nobody matches that search' : show ? 'None right now' : 'No open leads'} sub={q || show ? undefined : 'New inquiries from your public page show up here.'} /> : (
          <ul className="divide-y divide-subtle">
            {found.slice((page - 1) * SIZE, page * SIZE).map((l) => {
              const s = state(l);
              const href = `${base}/${l.id}`;
              return (
                <li key={l.id} className="grid grid-cols-1 items-center gap-x-4 gap-y-2 px-5 py-4 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,220px)_150px]" data-testid="lead">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2"><Link href={href} className="text-base font-semibold text-accent-text hover:underline">{l.name}</Link>
                      {l.email && clientEmails.has(l.email.toLowerCase()) && <Pill tone="success" dot={false}>Also a client</Pill>}</p>
                    <p className="truncate text-fg-2">{[l.propertyAddress, l.homes > 1 && `${l.homes} homes`, l.rentEstimate && `rent about ${usd(l.rentEstimate)}`].filter(Boolean).join(' · ') || 'No address yet'}</p>
                    <p className="truncate text-fg-3">{[l.phone, l.email, LEAD_SOURCE_LABELS[l.source as keyof typeof LEAD_SOURCE_LABELS] ?? l.source].filter(Boolean).join(' · ')}</p>
                  </div>
                  <div className="min-w-0"><Pill tone={s.tone}>{s.label}</Pill><p className="mt-1 text-fg-3" data-testid="lead-link">{s.detail}</p></div>
                  <div className="sm:text-right"><LinkButton href={`${href}${manage ? s.hash ?? '' : ''}`} variant={manage && s.primary ? 'primary' : 'secondary'}>{manage ? s.next : 'View'}</LinkButton></div>
                </li>
              );
            })}
          </ul>
        )}
        {pages > 1 && <Pager base={base} param="page" page={page} pages={pages} total={found.length} size={SIZE} query={{ show: show || undefined, q: q || undefined }} testId="lead-pager" />}
      </Card>

      <p className="text-sm text-fg-3">New owners can ask you themselves on your public page: <Link href={`/rentals/${slug}/owners`} className="font-semibold text-accent-text hover:underline" target="_blank">open the inquiry form</Link></p>
    </Page>
  );
}
