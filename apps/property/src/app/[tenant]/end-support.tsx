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
      className="ms-2 inline-flex min-h-[44px] items-center rounded-md bg-white px-3 font-semibold text-[#7F1D1D] underline-offset-2 hover:underline disabled:opacity-60 sm:min-h-8"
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
