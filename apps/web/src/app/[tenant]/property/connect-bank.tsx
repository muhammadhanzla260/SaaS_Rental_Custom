'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Button } from '@/components/kit/core';
import { useToast } from '@/components/kit/overlays';
import { bankFeedLinkTokenAction, bankFeedReconnectedAction, connectBankFeedAction } from '@/server/actions/bank-feed';

type PlaidHandler = { open: () => void; destroy: () => void };
type PlaidSuccessMeta = { institution?: { name?: string | null } | null };
declare global {
  interface Window {
    Plaid?: { create: (o: { token: string; receivedRedirectUri?: string; onSuccess: (publicToken: string, meta: PlaidSuccessMeta) => void; onExit: (err: unknown) => void }) => PlaidHandler };
  }
}

const SCRIPT = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';
/** Kept for a bank that signs in on its own site and sends the person back to /plaid/oauth. */
export const PLAID_PENDING = 'rh:plaid-pending';

/** Plaid's script, loaded from Plaid (it must not be bundled), once per page. */
export function loadPlaid(): Promise<NonNullable<Window['Plaid']>> {
  if (window.Plaid) return Promise.resolve(window.Plaid);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => (window.Plaid ? resolve(window.Plaid) : reject(new Error('Plaid did not load')));
    s.onerror = () => reject(new Error('Could not reach Plaid. Check the connection and try again.'));
    document.head.appendChild(s);
  });
}

/** After Plaid: a new connection is saved, a reconnect is marked fixed. Shared with the /plaid/oauth page. */
export async function finishPlaid(slug: string, feedId: string | null, publicToken: string, meta: PlaidSuccessMeta) {
  return feedId ? bankFeedReconnectedAction(slug, feedId) : connectBankFeedAction(slug, publicToken, meta.institution?.name ?? null);
}

/** "Connect bank" (or "Reconnect" with feedId): opens Plaid, where the person signs in to their bank. */
export function ConnectBank({ slug, feedId, label, variant = 'primary', testId }: { slug: string; feedId?: string; label: string; variant?: 'primary' | 'secondary'; testId?: string }) {
  const toast = useToast();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState(false);
  const open = () => start(async () => {
    const t = await bankFeedLinkTokenAction(slug, feedId);
    if (!t.ok) { toast(t.error, 'error'); return; }
    let plaid;
    try { plaid = await loadPlaid(); } catch (e) { toast((e as Error).message, 'error'); return; }
    try { sessionStorage.setItem(PLAID_PENDING, JSON.stringify({ slug, feedId: feedId ?? null, token: t.data!.token })); } catch { /* private mode: OAuth banks need a second try */ }
    setBusy(true);
    const handler = plaid.create({
      token: t.data!.token,
      onSuccess: async (publicToken, meta) => {
        const r = await finishPlaid(slug, feedId ?? null, publicToken, meta);
        toast(r.ok ? (r.message ?? 'Saved') : r.error, r.ok ? 'ok' : 'error');
        try { sessionStorage.removeItem(PLAID_PENDING); } catch { /* ignore */ }
        setBusy(false);
        handler.destroy();
        router.refresh();
      },
      onExit: () => { setBusy(false); handler.destroy(); },
    });
    handler.open();
  });
  return <Button variant={variant} pending={pending || busy} onClick={open} data-testid={testId}>{label}</Button>;
}
