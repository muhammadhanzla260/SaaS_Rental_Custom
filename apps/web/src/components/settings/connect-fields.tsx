'use client';

import { MAIL_PRESETS, PAYMENT_PROVIDERS } from '@rental/core';
import { Field, Input, RadioCards, Segmented, Select } from '@/components/kit';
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

/**
 * Card payments. Where Connect with Stripe is set up (`stripe.info.ready`), Stripe is one button: no key fields. The key
 * fields stay only for a workspace that already runs on pasted keys, or a server without Connect.
 * `stripe.location`: a location uses the workspace's connected Stripe account, so there is nothing to connect here.
 */
export function PaymentFields({ s, stripe }: { s: Scope; stripe?: { slug: string; info: StripeConnectInfo; readOnly?: boolean; location?: boolean } }) {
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
      {m.provider === 'stripe' && !plugAndPlay && (
        <div className="anim-rise grid grid-cols-1 gap-5 sm:grid-cols-2">
          <T s={s} name="publishableKey" label="Publishable key" mono placeholder="pk_test_…" />
          <Secret s={s} name="secretKey" label="Secret key" saved={m.hasSecret} hint="Use a test key (sk_test_) until you go live." placeholder="sk_test_…" />
          {m.keyMode && <p className="text-[13px] text-fg-2 sm:col-span-2">Saved key is in <strong className="text-fg">{m.keyMode}</strong> mode.</p>}
          {m.webhookUrl && (
            <div className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-subtle bg-sunken p-4 sm:col-span-2">
              <div>
                <p className="text-sm font-semibold text-fg">Let Stripe tell us about payments, refunds and disputes</p>
                <p className="mt-1 text-[13px] text-fg-2">In Stripe → Developers → Webhooks, add this address and pick the events <span className="mono">payment_intent.succeeded</span>, <span className="mono">charge.refunded</span> and <span className="mono">charge.dispute.*</span>. Then paste the signing secret Stripe shows below. Optional, but disputes reach you within seconds instead of within 15 minutes.</p>
              </div>
              <Input readOnly mono value={m.webhookUrl} aria-label="Webhook address for Stripe" onFocus={(e) => e.currentTarget.select()} />
              <Secret s={s} name="webhookSecret" label="Signing secret" saved={!!m.hasWebhookSecret} hint="Starts with whsec_. Encrypted, never shown again." placeholder="whsec_…" />
              <p className="text-[13px] text-fg-2">{m.lastEventAt ? `Last message from Stripe: ${new Date(m.lastEventAt).toLocaleString()}.` : m.hasWebhookSecret ? 'No message from Stripe yet. Use "Send test event" in Stripe to check.' : 'Not set up yet.'}</p>
            </div>
          )}
        </div>
      )}
      {m.provider === 'ipos' && (
        <div className="anim-rise grid grid-cols-1 gap-5 sm:grid-cols-2">
          <T s={s} name="merchantId" label="Terminal ID (TPN)" mono />
          <Secret s={s} name="secretKey" label="Auth token" saved={m.hasSecret} hint="Encrypted. Never shown again." />
        </div>
      )}
    </div>
  );
}
