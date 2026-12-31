import Link from 'next/link';
import { listOwnerClients, listOwnerLeads } from '@rental/property/server';
import { Card, EmptyState, LinkButton, PageTitle, Pill } from '@rental/ui';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { OwnerTabs, StatusChips } from '../owner-tabs';
import { ListSearch, Page, Pager, usd } from '../ui';
import { HOME, isRented, owes } from './labels';

export const metadata = { title: 'Clients' };
const SIZE = 25;

export default async function ClientsPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ show?: string; q?: string; page?: string }> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await pageContext(slug, 'property.view');
  const [clients, leads] = await Promise.all([listOwnerClients(db, ctx.tenant.id), listOwnerLeads(db, ctx.tenant.id)]);
  const groups = { rented: clients.filter(isRented), working: clients.filter((c) => !isRented(c)), owes: clients.filter(owes), referral: clients.filter((c) => c.agreements.some((a) => a.referralDue)) };
  const show = sp.show && Object.hasOwn(groups, sp.show) ? (sp.show as keyof typeof groups) : '';
  const q = (sp.q ?? '').trim().slice(0, 100);
  const found = (show ? groups[show] : clients).filter((c) => !q || [c.name, c.email, c.phone, ...c.homes.flatMap((h) => [h.name, h.address])].some((v) => v?.toLowerCase().includes(q.toLowerCase())));
  const pages = Math.max(Math.ceil(found.length / SIZE), 1);
  const page = Math.min(Math.max(Math.trunc(Number(sp.page) || 1), 1), pages);
  const base = `/${slug}/clients`;

  return (
    <Page>
      <PageTitle title="Clients" sub="Owners who signed the agreement, and the homes you manage for them." />
      <OwnerTabs slug={slug} on="clients" leads={leads.filter((l) => l.stage !== 'signed' && l.stage !== 'lost').length} clients={clients.length} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <StatusChips base={base} on={show} items={[
          { id: '', label: 'All', count: clients.length }, { id: 'working', label: 'Not rented yet', count: groups.working.length }, { id: 'rented', label: 'Rented', count: groups.rented.length },
          { id: 'owes', label: 'Payment due', count: groups.owes.length }, { id: 'referral', label: 'Ask for a referral', count: groups.referral.length },
        ]} />
        <ListSearch base={base} name="q" value={q} placeholder="Name, home or email" keep={{ show: show || undefined }} testId="client-search" />
      </div>

      <Card className="p-0" data-testid="client-list">
        {found.length === 0 ? <EmptyState title={q ? 'Nobody matches that search' : show ? 'None right now' : 'No clients yet'} sub={q || show ? undefined : 'When an owner signs the agreement, they show up here.'} /> : (
          <ul className="divide-y divide-subtle">
            {found.slice((page - 1) * SIZE, page * SIZE).map((c) => (
              <li key={c.id} className="grid grid-cols-1 items-center gap-x-4 gap-y-2 px-5 py-4 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_90px]" data-testid="client">
                <div className="min-w-0">
                  <Link href={`${base}/${c.id}`} className="text-base font-semibold text-accent-text hover:underline">{c.name}</Link>
                  <p className="truncate text-fg-3">{[c.phone, c.email].filter(Boolean).join(' · ')}</p>
                  <p className="text-fg-3">{c.signedAt ? `Signed ${c.signedAt}` : 'Added with their home'}</p>
                </div>
                <div className="flex min-w-0 flex-col gap-1.5">
                  {c.homes.length === 0 && <p className="font-semibold text-warning">No home added yet</p>}
                  {c.homes.map((h) => <p key={h.id} className="flex flex-wrap items-center gap-2"><span className="font-medium">{h.name}</span><Pill tone={HOME[h.status][1]}>{HOME[h.status][0]}</Pill></p>)}
                  {Number(c.reserveDue) > 0 && <p className="font-semibold text-warning">Repair reserve not paid: {usd(c.reserveDue)}</p>}
                  {Number(c.otherDue) > 0 && <p className="font-semibold text-warning">Asked to pay: {usd(c.otherDue)}</p>}
                </div>
                <div className="sm:text-right"><LinkButton href={`${base}/${c.id}`} variant="secondary">Open</LinkButton></div>
              </li>
            ))}
          </ul>
        )}
        {pages > 1 && <Pager base={base} param="page" page={page} pages={pages} total={found.length} size={SIZE} query={{ show: show || undefined, q: q || undefined }} testId="client-pager" />}
      </Card>
    </Page>
  );
}
