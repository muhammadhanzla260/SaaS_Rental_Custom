'use client';

import { MAIL_PRESETS, PAYMENT_PROVIDERS } from '@rental/core';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Button, Field, Input, Pill, RadioCards, Segmented, Select, useToast } from '@rental/ui';
import { removeStripeKeysAction } from '@/server/actions/payment-options';
import { fid, type Scope } from '@/components/fields/scope';
import { StripeConnectPanel, type StripeConnectInfo } from '@/components/settings/stripe-connect';

export type ConnectDraft = {
  mail: { mode: 'platform' | 'smtp'; provider: 'google' | 'microsoft' | 'zoho' | 'other'; host: string; port: number; security: 'starttls' | 'ssl' | 'none'; username: string; password: string; fromName: string; fromEmail: string; hasSecret: boolean; verifiedAt?: string | null };
  sms: { provider: 'none' | 'twilio' | 'quo'; sendingNumber: string; accountId: string; apiKey: string; hasSecret: boolean };
  payments: {
    provider: 'manual' | 'stripe' | 'ipos'; publishableKey: string; secretKey: string; merchantId: string; hasSecret: boolean; keyMode?: string | null;
    /** Stripe webhooks (release 2): this account's private address, the write-only signing secret, and when Stripe last called. */
    webhookUrl?: string | null; webhookSecret?: string; hasWebhookSecret?: boolean; lastEventAt?: string | null;
  };
};

/** Payload for connectStepSchema: empty secrets mean "keep the saved one". */
export function connectPayload(c: ConnectDraft) {
  return {
    mail: { ...c.mail, password: c.mail.password || undefined },
    sms: { ...c.sms, apiKey: c.sms.apiKey || undefined },
    payments: { ...c.payments, secretKey: c.payments.secretKey || undefined, webhookSecret: c.payments.webhookSecret || undefined },
  };
}

function T({ s, name, label, hint, type = 'text', placeholder, mono, optional }: { s: Scope; name: string; label: string; hint?: string; type?: string; placeholder?: string; mono?: boolean; optional?: boolean }) {
  return (
    <Field label={label} htmlFor={fid(s, name)} hint={hint} error={s.err(name)} optional={optional}>
      <Input id={fid(s, name)} type={type} mono={mono} value={s.v[name] ?? ''} placeholder={placeholder} invalid={!!s.err(name)} autoComplete="off" onChange={(e) => s.set(name, e.target.value)} />
    </Field>
  );
}

function Secret({ s, name, label, saved, hint, placeholder }: { s: Scope; name: string; label: string; saved: boolean; hint: string; placeholder?: string }) {
  return (
    <Field label={label} htmlFor={fid(s, name)} hint={saved ? 'Saved and encrypted. Leave empty to keep it.' : hint} error={s.err(name)}>
      <Input id={fid(s, name)} type="password" autoComplete="new-password" mono value={s.v[name] ?? ''} placeholder={saved ? '••••••••••' : placeholder} invalid={!!s.err(name)} onChange={(e) => s.set(name, e.target.value)} />
    </Field>
  );
}

export function MailFields({ s, orgName, platformOption = true }: { s: Scope; orgName: string; platformOption?: boolean }) {
  const m = s.v as ConnectDraft['mail'];
  const preset = (key: string) => {
    const p = MAIL_PRESETS.find((x) => x.key === key)!;
    s.set('provider', p.key);
    if (p.host) { s.set('host', p.host); s.set('port', p.port); s.set('security', p.security); }
  };
  return (
    <div className="flex flex-col gap-5">
      {platformOption && (
        <RadioCards
          label="Email sending"
          value={m.mode}
          onChange={(x) => s.set('mode', x)}
          options={[
            { value: 'smtp', label: 'My own mail server (SMTP)', sub: 'Emails come from your domain. Best for deliverability.' },
            { value: 'platform', label: 'Send from the shared mail service for now', sub: 'From no-reply with your name. Switch any time.' },
          ]}
        />
      )}
      {m.mode === 'smtp' && (
        <div className="anim-rise flex flex-col gap-5">
          <Field label="Provider" htmlFor={fid(s, 'provider')}>
            {/* Four long names don't fit a phone: a dropdown there, buttons from tablet up. */}
            <Select id={fid(s, 'provider')} value={m.provider} onChange={(e) => preset(e.target.value)} className="sm:hidden">
              {MAIL_PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            </Select>
            <div className="max-sm:hidden"><Segmented label="Mail provider" value={m.provider} onChange={preset} options={MAIL_PRESETS.map((p) => ({ value: p.key, label: p.label }))} /></div>
          </Field>
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-[minmax(0,1fr)_110px_150px]">
            <T s={s} name="host" label="SMTP host" mono />
            <Field label="Port" htmlFor={fid(s, 'port')} error={s.err('port')}>
              <Input id={fid(s, 'port')} mono inputMode="numeric" value={String(m.port)} onChange={(e) => s.set('port', Number(e.target.value.replace(/\D/g, '')) || 0)} />
            </Field>
            <Field label="Security" htmlFor={fid(s, 'security')}>
              <Select id={fid(s, 'security')} value={m.security} onChange={(e) => s.set('security', e.target.value)}>
                <option value="starttls">STARTTLS</option>
                <option value="ssl">SSL / TLS</option>
                <option value="none">None</option>
              </Select>
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <T s={s} name="username" label="Username" />
            <Secret s={s} name="password" label="Password or app password" saved={m.hasSecret} hint="Encrypted. Never shown again." />
            <T s={s} name="fromName" label="From name" optional placeholder={orgName} />
            <T s={s} name="fromEmail" label="From email" type="email" placeholder="bookings@yourbusiness.com" />
          </div>
        </div>
      )}
    </div>
  );
}

export function SmsFields({ s }: { s: Scope }) {
  const m = s.v as ConnectDraft['sms'];
  return (
    <div className="flex flex-col gap-5">
      <Segmented label="Text message provider" value={m.provider} onChange={(x) => s.set('provider', x)} options={[{ value: 'quo', label: 'Quo' }, { value: 'twilio', label: 'Twilio' }, { value: 'none', label: 'Not now' }]} />
      {m.provider !== 'none' && (
        <div className="anim-rise grid grid-cols-1 gap-5 sm:grid-cols-2">
          <T s={s} name="sendingNumber" label="Sending number" type="tel" placeholder="+1 512 555 0100" />
          {m.provider === 'twilio' && <T s={s} name="accountId" label="Account SID" mono />}
          <Secret s={s} name="apiKey" label="API key" saved={m.hasSecret} hint="Encrypted. Never shown again." />
        </div>
      )}
    </div>
  );
}

/** Where the owner finds the two keys (kept here so the browser bundle does not pull in the Stripe server library). */
const STRIPE_KEYS = { live: 'https://dashboard.stripe.com/apikeys', test: 'https://dashboard.stripe.com/test/apikeys', register: 'https://dashboard.stripe.com/register' };

/**
 * Stripe with the business's own account (every vertical), in one step: copy two keys, save. Rent Hatch checks them
 * and creates the webhook in their Stripe account itself, so there is no signing secret to copy. The by-hand webhook
 * stays only as a fallback, when Rent Hatch could not add it (a restricted key, say).
 */
function StripeKeysSetup({ s, m, stripe }: { s: Scope; m: ConnectDraft['payments']; stripe?: StripeProp }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [confirm, setConfirm] = useState(false);
  const step = 'grid size-6 shrink-0 place-items-center rounded-full bg-accent-soft text-xs font-bold text-accent-text';
  const link = 'font-semibold text-accent-text hover:underline';
  return (
    <div className="anim-rise flex flex-col gap-5">
      {m.hasSecret && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-subtle bg-sunken p-4">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="flex items-center gap-2 text-sm font-semibold text-fg">Stripe is connected <Pill tone={m.keyMode === 'live' ? 'success' : 'warning'}>{m.keyMode === 'live' ? 'Live' : 'Test mode'}</Pill></span>
            <span className="text-[13px] text-fg-2">
              {m.hasWebhookSecret
                ? (m.lastEventAt ? `Stripe updates are on. Last update: ${new Date(m.lastEventAt).toLocaleString()}.` : 'Stripe updates are on (Rent Hatch set them up).')
                : 'Stripe updates are not on yet, so payments are checked every 15 minutes. Press Save to try again.'}
            </span>
          </div>
          {stripe && !stripe.readOnly && (confirm ? (
            <span className="inline-flex items-center gap-3 text-[13px]">
              <span className="text-fg-2">Remove Stripe? Customers can no longer pay by card.</span>
              <button type="button" className="font-semibold text-danger hover:underline" disabled={pending}
                onClick={() => start(async () => { const r = await removeStripeKeysAction(stripe.slug, stripe.locationId ?? null); setConfirm(false); toast(r.ok ? r.message ?? 'Removed.' : r.error ?? 'Something went wrong.', r.ok ? 'ok' : 'error'); if (r.ok) router.refresh(); })}>Yes, remove</button>
              <button type="button" className="font-semibold text-fg-2 hover:text-fg" onClick={() => setConfirm(false)}>Keep</button>
            </span>
          ) : <Button size="sm" variant="secondary" onClick={() => setConfirm(true)}>Remove Stripe</Button>)}
        </div>
      )}
      <ol className="flex flex-col gap-3 text-[13px] text-fg-2">
        <li className="flex gap-3"><span className={step}>1</span><span>
          Open <a className={link} href={STRIPE_KEYS.live} target="_blank" rel="noopener noreferrer">Stripe → Developers → API keys ↗</a>.
          {' '}Testing first? Open the <a className={link} href={STRIPE_KEYS.test} target="_blank" rel="noopener noreferrer">test keys ↗</a> instead.
          {' '}No Stripe account yet? <a className={link} href={STRIPE_KEYS.register} target="_blank" rel="noopener noreferrer">Create one ↗</a> (free, about 10 minutes).
        </span></li>
        <li className="flex gap-3"><span className={step}>2</span><span>Copy the <strong className="text-fg">Publishable key</strong> (starts with pk_) and paste it below.</span></li>
        <li className="flex gap-3"><span className={step}>3</span><span>Press <strong className="text-fg">Reveal</strong> on the <strong className="text-fg">Secret key</strong> (starts with sk_), copy it and paste it below.</span></li>
        <li className="flex gap-3"><span className={step}>4</span><span>Save. Rent Hatch checks the keys and connects Stripe&apos;s payment updates for you. Nothing else to set up.</span></li>
      </ol>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <T s={s} name="publishableKey" label="Publishable key" mono placeholder="pk_live_…" />
        <Secret s={s} name="secretKey" label="Secret key" saved={m.hasSecret} hint="Encrypted. Never shown again." placeholder="sk_live_…" />
      </div>
      {m.hasSecret && !m.hasWebhookSecret && m.webhookUrl && (
        <details className="rounded-[var(--radius-card)] border border-subtle p-4 text-[13px] text-fg-2">
          <summary className="cursor-pointer font-semibold text-fg">Set up Stripe updates by hand instead</summary>
          <div className="mt-3 flex flex-col gap-3">
            <p>In Stripe → Developers → Webhooks, add this address with the events <span className="mono">payment_intent.succeeded</span>, <span className="mono">charge.refunded</span> and <span className="mono">charge.dispute.*</span>, then paste the signing secret below.</p>
            <Input readOnly mono value={m.webhookUrl} aria-label="Webhook address for Stripe" onFocus={(e) => e.currentTarget.select()} />
            <Secret s={s} name="webhookSecret" label="Signing secret" saved={false} hint="Starts with whsec_. Encrypted, never shown again." placeholder="whsec_…" />
          </div>
        </details>
      )}
    </div>
  );
}

/**
 * Card payments. Where Connect with Stripe is set up (`stripe.info.ready`), Stripe is one button: no key fields. The key
 * fields stay only for a workspace that already runs on pasted keys, or a server without Connect.
 * `stripe.location`: a location uses the workspace's connected Stripe account, so there is nothing to connect here.
 */
type StripeProp = { slug: string; info: StripeConnectInfo; readOnly?: boolean; location?: boolean; locationId?: string | null };

export function PaymentFields({ s, stripe }: { s: Scope; stripe?: StripeProp }) {
  const m = s.v as ConnectDraft['payments'];
  const plugAndPlay = !!stripe?.info.ready && !stripe.info.legacyKeys && !(stripe.location && m.hasSecret);
  return (
    <div className="flex flex-col gap-5">
      <RadioCards label="Card payments" columns={3} value={m.provider} onChange={(x) => s.set('provider', x)} options={PAYMENT_PROVIDERS.map((p) => ({ value: p.key, label: p.label, sub: p.sub }))} />
      {m.provider === 'stripe' && plugAndPlay && (
        stripe!.location
          ? <p className="anim-rise rounded-[var(--radius-card)] border border-subtle bg-sunken p-4 text-[13px] text-fg-2">Locations take cards through the workspace&apos;s Stripe account (Settings › Payments › Connect with Stripe). Switch off &quot;Use a separate payment account here&quot; to use it for this location.</p>
          : <div className="anim-rise"><StripeConnectPanel slug={stripe!.slug} info={stripe!.info} readOnly={stripe!.readOnly} /></div>
      )}
      {m.provider === 'stripe' && !plugAndPlay && <StripeKeysSetup s={s} m={m} stripe={stripe} />}
      {m.provider === 'ipos' && (
        <div className="anim-rise grid grid-cols-1 gap-5 sm:grid-cols-2">
          <T s={s} name="merchantId" label="Terminal ID (TPN)" mono />
          <Secret s={s} name="secretKey" label="Auth token" saved={m.hasSecret} hint="Encrypted. Never shown again." />
        </div>
      )}
    </div>
  );
}
