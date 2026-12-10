'use client';

import Link from 'next/link';
import { cx } from '@rental/ui';

/**
 * Sign in / Create account, at the top of both forms, so an existing user never has to scroll past
 * the whole sign-up to find their way in (and a new one sees where to register). `query` is what the app
 * carries between its auth screens (events: vertical=cars), already encoded.
 */
export function AuthTabs({ current, query, labels }: { current: 'sign-in' | 'register'; query?: string; labels?: { signIn: string; createAccount: string } }) {
  const q = query ? `?${query}` : '';
  const tabs = [
    { id: 'sign-in', label: labels?.signIn ?? 'Sign in', href: `/sign-in${q}` },
    { id: 'register', label: labels?.createAccount ?? 'Create account', href: `/register${q}` },
  ] as const;
  return (
    <nav aria-label="Account" className="mb-8 grid grid-cols-2 gap-1 rounded-full border border-line bg-surface-2 p-1" data-testid="auth-tabs">
      {tabs.map((t) => (
        <Link
          key={t.id}
          href={t.href}
          aria-current={current === t.id ? 'page' : undefined}
          className={cx('grid min-h-11 place-items-center rounded-full text-center text-[15px] font-semibold transition-colors', current === t.id ? 'bg-night text-white shadow-sm dark:bg-fg dark:text-night' : 'text-fg-2 hover:text-fg')}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
