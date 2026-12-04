'use client';

import { useEffect } from 'react';

/**
 * The error screen inside a workspace (app/[tenant]/error.tsx, app/coach/[tenant]/error.tsx). Same words
 * as before; the menu stays usable, and the crash goes to the platform activity log with its reference.
 */
export function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    try {
      window.dispatchEvent(new CustomEvent('rh:crash', { detail: { digest: error.digest, message: error.digest ? undefined : error.message } }));
    } catch {
      // Nothing to record.
    }
  }, [error]);
  return (
    <main id="main" className="flex min-h-[60dvh] flex-col items-center justify-center gap-3 px-4 text-center">
      <svg viewBox="0 0 24 24" className="size-10 text-fg" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3 2 21h20L12 3Z" /><path d="M12 10v4" /><path d="M12 17.5v.01" />
      </svg>
      <h1 className="text-2xl font-semibold text-fg">This page couldn&rsquo;t load</h1>
      <p className="max-w-sm text-fg-2">A server error occurred. Reload to try again.</p>
      <button type="button" onClick={() => { reset(); window.location.reload(); }} className="mt-2 rounded-ui-sm bg-night px-4 py-2 font-semibold text-white">
        Reload
      </button>
      {error.digest && <p className="mono mt-6 text-xs text-fg-2">ERROR {error.digest}</p>}
    </main>
  );
}
