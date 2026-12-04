'use client';

import { LogOut } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { authClient } from '@/lib/auth-client';

/** Sign out, or sign in as someone else, from the workspace picker (DR-15). */
export function AccountSwitch() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const out = (to: string, forget = false) =>
    start(async () => {
      if (forget) {
        try { localStorage.removeItem('rh:last-email'); } catch { /* private mode */ }
      }
      await authClient.signOut();
      router.replace(to);
      router.refresh();
    });
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={pending} onClick={() => out('/sign-in', true)} className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-3 text-sm font-semibold text-fg-2 hover:bg-sunken hover:text-fg">Use another account</button>
      <button type="button" disabled={pending} onClick={() => out('/sign-in')} className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] px-3 text-sm font-semibold text-fg-2 hover:bg-sunken hover:text-fg" data-testid="orgs-sign-out">
        <LogOut className="size-4" aria-hidden="true" /> Sign out
      </button>
    </div>
  );
}
