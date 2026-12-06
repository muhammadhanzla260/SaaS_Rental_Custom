'use client';

import { useEffect, useState } from 'react';
import { finishPlaid, loadPlaid, PLAID_PENDING } from '../../[tenant]/property/connect-bank';

/** Reopens Plaid with the token kept before the person left for their bank, then goes back to Connections. */
export function PlaidReturn() {
  const [message, setMessage] = useState('Finishing the connection with your bank…');
  useEffect(() => {
    let pending: { slug: string; feedId: string | null; token: string } | null = null;
    try { pending = JSON.parse(sessionStorage.getItem(PLAID_PENDING) ?? 'null'); } catch { pending = null; }
    if (!pending || !/^[a-z0-9-]{1,60}$/.test(pending.slug)) {
      setMessage('This connection was started in another tab or has expired. Go back to Connections and press Connect bank again.');
      return;
    }
    const { slug, feedId, token } = pending;
    const back = `/${slug}/property/connections`;
    loadPlaid().then((plaid) => {
      const handler = plaid.create({
        token,
        receivedRedirectUri: window.location.href,
        onSuccess: async (publicToken, meta) => {
          const r = await finishPlaid(slug, feedId, publicToken, meta);
          sessionStorage.removeItem(PLAID_PENDING);
          setMessage(r.ok ? (r.message ?? 'Connected.') : r.error);
          window.location.assign(back);
        },
        onExit: () => { sessionStorage.removeItem(PLAID_PENDING); window.location.assign(back); },
      });
      handler.open();
    }, (e: Error) => setMessage(e.message));
  }, []);
  return <p className="text-base text-fg-2" role="status">{message}</p>;
}
