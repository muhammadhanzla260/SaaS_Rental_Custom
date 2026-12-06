'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { Button, Pill, useToast } from '@/components/kit';
import { useConnectTab } from '@/components/use-connect-tab';
import { disconnectStripeAction, startStripeConnectAction } from '@/server/actions/payment-options';
import type { StripeConnectInfo } from '@/server/stripe-check';

export type { StripeConnectInfo };

/**
 * Card payments, plug and play: the owner presses Connect with Stripe, signs in to their own Stripe account (or makes
 * one) on Stripe's page, approves, and is done. Rent Hatch's platform already has the keys and the webhook, so there is
 * nothing to copy or paste. Stripe opens in a new tab; this panel updates itself when it comes back.
 */
export function StripeConnectPanel({ slug, info, readOnly, result = null }: {
  slug: string; info: StripeConnectInfo; readOnly?: boolean; result?: { kind: 'success' | 'warning' | 'danger'; text: string } | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const done = (r: { ok: boolean; message?: string; error?: string }) => {
    if (r.ok) { if (r.message) toast(r.message); router.refresh(); } else toast(r.error ?? 'Something went wrong.', 'error');
  };
  const open = useConnectTab({ channel: `stripe:${slug}`, param: 'stripe', result, start, label: 'Stripe' });

  if (info.connected) {
    return (
      <div className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-subtle bg-sunken p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-fg">Stripe is connected</span>
            <Pill tone={info.mode === 'live' ? 'success' : 'warning'}>{info.mode === 'live' ? 'Live' : 'Test mode'}</Pill>
          </div>
          {!readOnly && <Button size="sm" variant="secondary" disabled={pending} onClick={() => start(async () => done(await disconnectStripeAction(slug)))}>Disconnect Stripe</Button>}
        </div>
        <p className="text-[13px] text-fg-2">Account <span className="mono">{info.account}</span>. Payments go straight to your Stripe account and Stripe pays out to your bank. Rent Hatch never sees your Stripe password.</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-subtle bg-sunken p-4">
      <div>
        <p className="text-sm font-semibold text-fg">Connect your Stripe account</p>
        <p className="mt-1 text-[13px] text-fg-2">Sign in to Stripe and approve Rent Hatch. It takes about a minute. No Stripe account yet? You can create one on the same page. No keys to copy, nothing else to set up.</p>
      </div>
      {!readOnly && (
        <Button className="self-start" disabled={pending || !info.ready} onClick={() => open(() => startStripeConnectAction(slug), done)}>Connect with Stripe</Button>
      )}
    </div>
  );
}
