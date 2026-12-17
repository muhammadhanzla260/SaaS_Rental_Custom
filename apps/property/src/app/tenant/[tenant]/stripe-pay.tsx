'use client';

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { ActionResult } from '@rental/kernel';
import { Button, Notice } from '@rental/ui';
import { enrollAutopayAction, stripeAutopaySetupAction, stripeCheckoutAction, syncPaymentAction } from './actions';

/**
 * Bank transfer through Stripe's own form. The bank details go from this browser straight to Stripe;
 * Rent Hatch only learns Stripe's id for the payment and the last 4 digits of the account.
 */
type Session = { clientSecret: string; publishableKey: string; sandbox: boolean };

const loaded = new Map<string, Promise<Stripe | null>>();
const stripeFor = (pk: string) => { if (!loaded.has(pk)) loaded.set(pk, loadStripe(pk)); return loaded.get(pk)!; };
const look = { theme: 'stripe' as const, variables: { borderRadius: '10px' } };

/** Where the payment lives: a tenant's rent unless the page says otherwise (an owner's payment). */
type Source = { start?: () => Promise<ActionResult<Session>>; sync?: () => Promise<ActionResult<boolean>>; returnTo?: string };

/** Pay one payment the tenant (or owner) already started. */
export function StripeCheckout({ slug, id, label, start, sync, returnTo }: { slug: string; id: string; label: string } & Source) {
  const [s, setS] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void (start ? start() : stripeCheckoutAction(slug, id)).then((r) => (r.ok && r.data ? setS(r.data) : setError(r.ok ? 'Could not open the payment form.' : r.error)));
  }, [slug, id, start]);
  if (error) return <Notice kind="danger">{error}</Notice>;
  if (!s) return <p className="text-sm text-fg-3" data-testid="stripe-loading">Opening the secure bank form…</p>;
  return (
    <Elements stripe={stripeFor(s.publishableKey)} options={{ clientSecret: s.clientSecret, appearance: look }}>
      {s.sandbox && <p className="mb-3 text-xs font-semibold text-warning">TEST MODE: use Stripe&apos;s test bank (choose &quot;Test Institution&quot;). No real money moves.</p>}
      <PayForm slug={slug} id={id} label={label} sync={sync} returnTo={returnTo} />
    </Elements>
  );
}

function PayForm({ slug, id, label, sync, returnTo }: { slug: string; id: string; label: string } & Omit<Source, 'start'>) {
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function pay() {
    if (!stripe || !elements) return;
    setBusy(true);
    setError(null);
    const r = await stripe.confirmPayment({ elements, redirect: 'if_required', confirmParams: { return_url: `${window.location.origin}${returnTo ?? `/tenant/${slug}/pay/${id}`}` } });
    if (r.error) { setBusy(false); return setError(r.error.message ?? 'The payment could not be started.'); }
    await (sync ? sync() : syncPaymentAction(slug, id));
    router.refresh();
  }
  return (
    <div className="flex flex-col gap-4">
      <PaymentElement onReady={() => setReady(true)} options={{ layout: 'tabs' }} />
      <Button size="lg" disabled={!ready || !stripe} pending={busy} onClick={pay} data-testid="stripe-pay">{label}</Button>
      {error && <Notice kind="danger">{error}</Notice>}
    </div>
  );
}

/** Autopay: save a bank account with Stripe (it shows the debit mandate), then store the enrolment. */
export function StripeAutopay({ slug, leaseId, rentCents, business }: { slug: string; leaseId: string; rentCents: number; business: string }) {
  const [day, setDay] = useState('1');
  const [max, setMax] = useState(String(Math.ceil((rentCents * 1.1) / 100)));
  const [agree, setAgree] = useState(false);
  const [s, setS] = useState<Session | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function begin() {
    setBusy(true);
    setError(null);
    const r = await stripeAutopaySetupAction(slug, leaseId);
    setBusy(false);
    if (r.ok && r.data) setS(r.data);
    else setError(r.ok ? 'Could not open the bank form.' : r.error);
  }
  if (s) {
    return (
      <Elements stripe={stripeFor(s.publishableKey)} options={{ clientSecret: s.clientSecret, appearance: look }}>
        {s.sandbox && <p className="mb-3 text-xs font-semibold text-warning">TEST MODE: use Stripe&apos;s test bank. No real money moves.</p>}
        <SaveForm slug={slug} leaseId={leaseId} day={day} max={max} />
      </Elements>
    );
  }
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-subtle p-3 text-sm" data-testid="stripe-autopay">
      <p className="font-semibold">Set up autopay</p>
      <p className="text-fg-3">We take what you owe on the day you pick, never more than your limit. Cancel any time here.</p>
      <label className="flex flex-col gap-1">Day of the month
        <select value={day} onChange={(e) => setDay(e.target.value)} className="rounded-lg border border-subtle bg-surface px-3 py-2" name="day">{Array.from({ length: 28 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}</select>
      </label>
      <label className="flex flex-col gap-1">Most to take in a month $
        <input value={max} onChange={(e) => setMax(e.target.value)} inputMode="decimal" name="max" className="rounded-lg border border-subtle bg-surface px-3 py-2" />
        <span className="text-xs text-fg-3">At least one month of rent</span>
      </label>
      <label className="flex items-start gap-2"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-1" name="agree" />
        <span>I authorise {business} to debit my bank account on the day above each month for the rent and charges then due, up to my limit, until I cancel autopay here. A cancellation at least 3 business days before the debit day stops that month&apos;s payment.</span></label>
      <Button disabled={!agree} pending={busy} onClick={begin} variant="secondary" data-testid="stripe-autopay-continue">Continue: add my bank</Button>
      {error && <Notice kind="danger">{error}</Notice>}
    </div>
  );
}

function SaveForm({ slug, leaseId, day, max }: { slug: string; leaseId: string; day: string; max: string }) {
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    if (!stripe || !elements) return;
    setBusy(true);
    setError(null);
    const r = await stripe.confirmSetup({ elements, redirect: 'if_required', confirmParams: { return_url: `${window.location.origin}/tenant/${slug}` } });
    if (r.error || !r.setupIntent) { setBusy(false); return setError(r.error?.message ?? 'Your bank account could not be saved.'); }
    const f = new FormData();
    f.set('leaseId', leaseId); f.set('day', day); f.set('max', max); f.set('setupIntentId', r.setupIntent.id); f.set('agree', 'on');
    const done = await enrollAutopayAction(slug, null, f);
    if (!done.ok) { setBusy(false); return setError(done.error); }
    router.refresh();
  }
  return (
    <div className="flex flex-col gap-4" data-testid="stripe-autopay-bank">
      <PaymentElement onReady={() => setReady(true)} options={{ layout: 'tabs' }} />
      <Button size="lg" disabled={!ready || !stripe} pending={busy} onClick={save} data-testid="stripe-autopay-save">Save bank and turn on autopay</Button>
      {error && <Notice kind="danger">{error}</Notice>}
    </div>
  );
}
