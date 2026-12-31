'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { consoleEndSupportAction } from '@/server/actions/console';

/** Ends this sign-in's platform support session and goes back to the property console. */
export function EndSupport() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      className="ms-2 rounded-md bg-white/20 px-2 py-0.5 underline-offset-2 hover:underline disabled:opacity-60"
      onClick={() => start(async () => {
        const r = await consoleEndSupportAction();
        router.push(r.ok ? (r.data?.href ?? '/console') : '/console');
        router.refresh();
      })}
    >
      {pending ? 'Ending…' : 'End support session'}
    </button>
  );
}
