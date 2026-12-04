import Link from 'next/link';
import { cx } from '@/components/kit';

/** Events / Cars on Home for a workspace that runs both (QA AM-07). */
export function HomeSwitch({ slug, current }: { slug: string; current: 'events' | 'cars' }) {
  const tabs = [
    { id: 'events', label: 'Events', href: `/${slug}` },
    { id: 'cars', label: 'Car rental', href: `/${slug}?view=cars` },
  ] as const;
  return (
    <nav aria-label="Home view" className="mb-5 inline-grid grid-cols-2 gap-1 rounded-full border border-line bg-surface-2 p-1" data-testid="home-switch">
      {tabs.map((t) => (
        <Link key={t.id} href={t.href} aria-current={current === t.id ? 'page' : undefined}
          className={cx('grid min-h-11 place-items-center rounded-full px-5 text-sm font-semibold', current === t.id ? 'bg-night text-white dark:bg-fg dark:text-night' : 'text-fg-2 hover:text-fg')}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
