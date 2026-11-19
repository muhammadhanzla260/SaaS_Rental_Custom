'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { cx } from '@/components/kit';

/**
 * Sign in / Create account, at the top of both forms, so an existing user never has to scroll past
 * the whole sign-up to find their way in (and a new one sees where to register). Keeps ?vertical=cars
 * from the current address, or from the choice made on the form.
 */
export function AuthTabs({ current, vertical, labels }: { current: 'sign-in' | 'register'; vertical?: string | null; labels?: { signIn: string; createAccount: string } }) {
  const [fromUrl, setFromUrl] = useState<string | null>(null);
  useEffect(() => { setFromUrl(new URLSearchParams(location.search).get('vertical')); }, []);
  const v = vertical ?? fromUrl;
  const q = v === 'events' ? '?vertical=events' : v === 'cars' ? '?vertical=cars' : '';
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
