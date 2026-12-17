import Link from 'next/link';

/** The one switch between the two kinds of owner: not signed (leads) and signed (clients). */
export function OwnerTabs({ slug, on, leads, clients }: { slug: string; on: 'leads' | 'clients'; leads: number; clients: number }) {
  const tabs = [
    { id: 'leads', href: `/${slug}/owner-leads`, title: 'Leads', count: leads, sub: 'Have not signed yet' },
    { id: 'clients', href: `/${slug}/clients`, title: 'Clients', count: clients, sub: 'Signed the agreement' },
  ] as const;
  return (
    <nav aria-label="Leads or clients" className="grid grid-cols-2 gap-3" data-testid="owner-tabs">
      {tabs.map((t) => (
        <Link key={t.id} href={t.href} aria-current={on === t.id ? 'page' : undefined}
          className={`flex items-center justify-between gap-3 rounded-lg border-2 bg-surface px-4 py-3 ${on === t.id ? 'border-accent' : 'border-subtle text-fg-2 hover:border-control hover:bg-hover'}`}>
          <span className="min-w-0"><span className="block text-base font-bold">{t.title}</span><span className="block text-sm text-fg-3">{t.sub}</span></span>
          <span className={`text-2xl font-bold ${on === t.id ? 'text-accent-text' : 'text-fg-3'}`} data-testid={`count-${t.id}`}>{t.count}</span>
        </Link>
      ))}
    </nav>
  );
}

/** Status filters as links, each with how many there are. */
export function StatusChips({ base, on, items }: { base: string; on: string; items: { id: string; label: string; count: number }[] }) {
  return (
    <nav aria-label="Filter by status" className="flex flex-wrap gap-2" data-testid="status-chips">
      {items.map((i) => (
        <Link key={i.id} href={i.id ? `${base}?show=${i.id}` : base} aria-current={on === i.id ? 'true' : undefined}
          className={`inline-flex min-h-9 items-center gap-2 rounded-full border px-3.5 text-sm font-semibold max-sm:min-h-11 ${on === i.id ? 'border-accent bg-accent text-on-accent' : 'border-control bg-surface hover:bg-hover'}`}>
          {i.label}<span className={on === i.id ? '' : 'text-fg-3'}>{i.count}</span>
        </Link>
      ))}
    </nav>
  );
}
