'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, ArrowDown, ArrowUp, Check, CreditCard, Info, Plus, Trash2 } from 'lucide-react';
import { useRef, useState, useTransition } from 'react';
import { kindInfo, PAYMENT_KINDS, PAYMENT_PRESETS, type PaymentExtras, type PaymentKind } from '@rental/core';
import { Button, Card, cx, Field, Input, Notice, PageTitle, Pill, Select, Textarea, Toggle, useToast } from '@rental/ui';
import { PageBody, Topbar } from '@rental/ui/shell';
import { useConnectTab } from '@/components/use-connect-tab';
import type { StripeConnectInfo } from '@/components/settings/stripe-connect';
import {
  applyPaymentPresetAction, deletePaymentOptionAction, disconnectStripeAction, reorderPaymentOptionsAction, savePaymentExtrasAction, savePaymentOptionAction, startStripeConnectAction,
} from '@/server/actions/payment-options';

export type OptionRow = {
  id: string; kind: PaymentKind; label: string; instructions: string; enabled: boolean;
  appliesTo: 'both' | 'deposit' | 'balance'; minAmount: string; maxAmount: string;
};
export type CheckItem = { tone: 'ok' | 'info' | 'warning'; text: string; fix?: { label: string; href: string } };

export function PaymentsSettings({ slug, rows, cardState, checks, extras, connect, result, readOnly }: {
  slug: string; rows: OptionRow[]; cardState: 'none' | 'test' | 'live'; checks: CheckItem[]; extras: PaymentExtras;
  connect: StripeConnectInfo; result: { kind: 'success' | 'warning' | 'danger'; text: string } | null; readOnly: boolean;
}) {
  const toast = useToast();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [adding, setAdding] = useState('');
  const done = (r: { ok: boolean; message?: string; error?: string }) => {
    if (r.ok) { if (r.message) toast(r.message); router.refresh(); } else toast(r.error ?? 'Something went wrong.', 'error');
  };
  // Stripe's onboarding opens in a new tab so the app stays open; this page updates itself when it is done.
  const openConnect = useConnectTab({ channel: `stripe:${slug}`, param: 'stripe', result, start, label: 'Stripe' });
  const used = new Set(rows.map((r) => r.kind));
  const free = PAYMENT_KINDS.filter((k) => !used.has(k.kind));

  const move = (i: number, d: -1 | 1) => {
    const ids = rows.map((r) => r.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    start(async () => done(await reorderPaymentOptionsAction(slug, ids)));
  };

  return (
    <>
      <Topbar crumbs={[{ label: 'Settings', href: `/${slug}/settings` }, { label: 'Payments' }]} />
      <PageBody wide>
        <PageTitle title="How do you get paid?" sub="Pick what suits you. You can change it any time, and customers only ever see what is switched on." />
        {result && <Notice kind={result.kind} className="mb-6">{result.text}</Notice>}

        <section aria-labelledby="pp" className="mb-8">
          <h2 id="pp" className="mb-3 text-[13px] font-bold uppercase tracking-[0.08em] text-fg-2">Start with a ready-made choice</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {PAYMENT_PRESETS.map((p) => {
              const covered = p.methods.length > 0 && p.methods.every((m) => used.has(m));
              return (
                <button
                  key={p.key} type="button" disabled={readOnly || pending}
                  onClick={() => start(async () => done(await applyPaymentPresetAction(slug, p.key)))}
                  className={cx('press flex flex-col items-start gap-1 rounded-[var(--radius-card)] border bg-surface p-4 text-start transition-colors hover:border-control disabled:opacity-60', covered ? 'border-accent' : 'border-subtle')}
                >
                  <span className="flex w-full items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-fg">{p.title}</span>
                    {covered ? <Pill tone="success">In use</Pill> : <span className="text-[13px] font-semibold text-accent-text">Use this →</span>}
                  </span>
                  <span className="text-[13px] text-fg-2">{p.text}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section aria-labelledby="cw" className="mb-8 flex max-w-4xl flex-col gap-3">
          <h2 id="cw" className="text-[13px] font-bold uppercase tracking-[0.08em] text-fg-2">What customers can choose at checkout</h2>

          <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex items-center gap-3">
              <span className="grid size-9 place-items-center rounded-[var(--radius-control)] bg-accent-soft text-accent-text"><CreditCard className="size-5" /></span>
              <div>
                <div className="text-sm font-semibold text-fg">Credit and debit card</div>
                <div className="text-[13px] text-fg-2">Pay on the quote page, save the card, charge the balance on event day.</div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Pill tone={cardState === 'live' ? 'success' : cardState === 'test' ? 'warning' : 'neutral'}>{cardState === 'live' ? 'Connected' : cardState === 'test' ? 'Test mode' : 'Not connected'}</Pill>
              {connect.connected ? (
                !readOnly && <Button size="sm" variant="secondary" disabled={pending} onClick={() => start(async () => done(await disconnectStripeAction(slug)))}>Disconnect Stripe</Button>
              ) : connect.ready && !readOnly ? (
                <Button size="sm" disabled={pending} onClick={() => openConnect(() => startStripeConnectAction(slug), done)}>Connect with Stripe</Button>
              ) : null}
              {/* Keys only where Connect is not set up, or for a workspace still on its pasted keys. */}
              {(!connect.ready || connect.legacyKeys) && (
                <Link href={`/${slug}/settings/workspace?tab=payments`} className="press inline-flex h-9 items-center rounded-[var(--radius-control)] border border-control bg-surface px-3 text-sm font-semibold text-fg hover:bg-hover">
                  {cardState === 'none' ? 'Set up card payments' : 'Card settings'}
                </Link>
              )}
            </div>
            {connect.connected && <p className="w-full text-[13px] text-fg-2">Linked with Connect with Stripe ({connect.account}). Payments go straight to your Stripe account. Rent Hatch never sees your Stripe password; you can remove its access here or in your Stripe dashboard.</p>}
          </Card>

          <CardExtras slug={slug} initial={extras} connected={cardState !== 'none'} readOnly={readOnly} onDone={done} />

          {rows.map((r, i) => (
            <OptionCard key={r.id + r.label + r.enabled + r.instructions} slug={slug} row={r} readOnly={readOnly} first={i === 0} last={i === rows.length - 1} onMove={(d) => move(i, d)} onDone={done} />
          ))}

          {rows.length === 0 && <Notice>Nothing here yet. Choose one of the ready-made options above, or add a way to pay below.</Notice>}

          {!readOnly && free.length > 0 && (
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Add another way to pay" htmlFor="add-kind">
                <Select id="add-kind" value={adding} onChange={(e) => setAdding(e.target.value)}>
                  <option value="">Choose…</option>
                  {free.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
                </Select>
              </Field>
              <Button variant="secondary" icon={<Plus className="size-4" />} disabled={!adding || pending}
                onClick={() => {
                  const info = kindInfo(adding)!;
                  start(async () => { const r = await savePaymentOptionAction(slug, { kind: info.kind, label: info.label, instructions: info.suggested, enabled: !info.needsDetails }); setAdding(''); done(r); });
                }}>Add</Button>
            </div>
          )}
        </section>

        <section aria-labelledby="chk" className="max-w-4xl">
          <h2 id="chk" className="mb-3 text-[13px] font-bold uppercase tracking-[0.08em] text-fg-2">Can my customers pay? A quick check</h2>
          <Card className="flex flex-col divide-y divide-subtle p-0">
            {checks.map((c, i) => (
              <div key={i} className="flex items-start gap-3 p-4">
                {c.tone === 'ok' ? <Check className="mt-0.5 size-4 shrink-0 text-success-fg" /> : c.tone === 'warning' ? <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning-fg" /> : <Info className="mt-0.5 size-4 shrink-0 text-fg-3" />}
                <p className="flex-1 text-sm text-fg-2">{c.text}</p>
                {c.fix && <Link href={c.fix.href} className="text-sm font-semibold text-accent-text hover:underline">{c.fix.label}</Link>}
              </div>
            ))}
          </Card>
        </section>
      </PageBody>
    </>
  );
}

function OptionCard({ slug, row, readOnly, first, last, onMove, onDone }: {
  slug: string; row: OptionRow; readOnly: boolean; first: boolean; last: boolean; onMove: (d: -1 | 1) => void;
  onDone: (r: { ok: boolean; message?: string; error?: string }) => void;
}) {
  const info = kindInfo(row.kind)!;
  const [v, setV] = useState(row);
  const [more, setMore] = useState(false);
  // Closed by default so the page stays short; a method still waiting for the owner's details opens itself.
  const [open, setOpen] = useState(info.needsDetails && !row.enabled);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const busy = useRef(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const dirty = JSON.stringify(v) !== JSON.stringify(row);
  const set = <K extends keyof OptionRow>(k: K, val: OptionRow[K]) => setV((p) => ({ ...p, [k]: val }));
  const body = (enabled = v.enabled) => ({
    id: v.id, kind: v.kind, label: v.label, instructions: v.instructions, enabled, appliesTo: v.appliesTo, minAmount: v.minAmount, maxAmount: v.maxAmount,
  });
  const save = (enabled = v.enabled) => {
    if (busy.current) return;
    busy.current = true;
    start(async () => {
      const r = await savePaymentOptionAction(slug, body(enabled));
      busy.current = false;
      if (!r.ok) {
        // QA AM-A1: the switch shows what is really saved, not what was just refused.
        setV((p) => ({ ...p, enabled: row.enabled }));
        setErrs(r.fieldErrors ?? {});
        if (r.fieldErrors?.instructions) setOpen(true);
        if (!r.fieldErrors) onDone(r);
        return;
      }
      setErrs({});
      onDone(r);
    });
  };
  const id = `opt-${row.id}`;
  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-fg">{info.label}</div>
          <div className="text-[13px] text-fg-2">{v.enabled ? 'Customers can choose this.' : info.needsDetails ? 'Off. Add your details, then switch it on.' : 'Off. Customers cannot see it.'}</div>
        </div>
        <div className="flex items-center gap-2">
          <Toggle checked={v.enabled} disabled={readOnly || pending} label={<span className="sr-only">Offer {info.label}</span>} onChange={(on) => { if (busy.current) return; set('enabled', on); save(on); }} />
          <button type="button" aria-label={`Move ${info.label} up`} disabled={readOnly || first} onClick={() => onMove(-1)} className="press grid size-11 place-items-center rounded-[var(--radius-control)] border border-control text-fg-2 hover:bg-hover disabled:opacity-40 sm:size-9"><ArrowUp className="size-4" /></button>
          <button type="button" aria-label={`Move ${info.label} down`} disabled={readOnly || last} onClick={() => onMove(1)} className="press grid size-11 place-items-center rounded-[var(--radius-control)] border border-control text-fg-2 hover:bg-hover disabled:opacity-40 sm:size-9"><ArrowDown className="size-4" /></button>
        </div>
      </div>

      {!open && (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="min-w-0 flex-1 whitespace-pre-line break-words text-[13px] text-fg-2 [overflow-wrap:anywhere]">{v.label !== info.label ? <><span className="font-semibold text-fg">{v.label}</span> · </> : null}{v.instructions || 'No instructions yet.'}</p>
          {!readOnly && <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>Edit</Button>}
        </div>
      )}

      {open && <>
      <fieldset disabled={readOnly} className="grid min-w-0 gap-4">
        <Field label="Name customers see" htmlFor={`${id}-label`} error={errs.label}>
          <Input id={`${id}-label`} value={v.label} invalid={!!errs.label} maxLength={40} onChange={(e) => set('label', e.target.value)} />
        </Field>
        <Field
          label="What the customer is told" htmlFor={`${id}-text`} error={errs.instructions}
          hint={<>{info.needsDetails && 'hint' in info ? `${info.hint}. ` : ''}Use <code className="mono">{'{amount}'}</code> and <code className="mono">{'{order}'}</code> and they are filled in for each order.</>}
        >
          <Textarea id={`${id}-text`} rows={3} value={v.instructions} invalid={!!errs.instructions} maxLength={600} onChange={(e) => set('instructions', e.target.value)} />
        </Field>
        {v.instructions !== info.suggested && (
          <button type="button" className="justify-self-start text-[13px] font-semibold text-accent-text hover:underline" onClick={() => set('instructions', info.suggested)}>Use the suggested wording</button>
        )}

        <button type="button" aria-expanded={more} onClick={() => setMore((m) => !m)} className="justify-self-start text-[13px] font-semibold text-fg-2 hover:text-fg">{more ? 'Hide extra options' : 'Extra options: when to offer it'}</button>
        {more && (
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Offer it for" htmlFor={`${id}-applies`}>
              <Select id={`${id}-applies`} value={v.appliesTo} onChange={(e) => set('appliesTo', e.target.value as OptionRow['appliesTo'])}>
                <option value="both">Deposit and balance</option>
                <option value="deposit">Deposit only</option>
                <option value="balance">Balance only</option>
              </Select>
            </Field>
            <Field label="Smallest amount" htmlFor={`${id}-min`} optional error={errs.minAmount} hint="Dollars, like 50 or 49.99. Leave empty (or 0) for no limit.">
              <Input id={`${id}-min`} inputMode="decimal" value={v.minAmount} placeholder="No minimum" invalid={!!errs.minAmount} onChange={(e) => set('minAmount', e.target.value)} />
            </Field>
            <Field label="Largest amount" htmlFor={`${id}-max`} optional error={errs.maxAmount}>
              <Input id={`${id}-max`} inputMode="decimal" value={v.maxAmount} placeholder="No limit" invalid={!!errs.maxAmount} onChange={(e) => set('maxAmount', e.target.value)} />
            </Field>
          </div>
        )}
      </fieldset>

      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" pending={pending} disabled={!dirty} onClick={() => save()}>Save</Button>
          <button type="button" className="text-[13px] font-semibold text-fg-2 hover:text-fg" onClick={() => { setV(row); setErrs({}); setOpen(false); }}>Close</button>
          {confirmRemove ? (
            <span className="ms-auto inline-flex items-center gap-3 text-[13px]">
              <span className="text-fg-2">Remove {info.label}? Customers stop seeing it.</span>
              <button type="button" className="font-semibold text-danger hover:underline" disabled={pending} onClick={() => start(async () => onDone(await deletePaymentOptionAction(slug, row.id)))}>Yes, remove</button>
              <button type="button" className="font-semibold text-fg-2 hover:text-fg" onClick={() => setConfirmRemove(false)}>Keep</button>
            </span>
          ) : (
            <button type="button" aria-label={`Remove ${info.label}`} className="press ms-auto inline-flex items-center gap-1.5 text-[13px] font-semibold text-danger hover:underline" disabled={pending}
              onClick={() => setConfirmRemove(true)}><Trash2 className="size-4" /> Remove</button>
          )}
        </div>
      )}
      </>}
    </Card>
  );
}

/** What the card provider may offer beyond cards. Each is one switch; the fee is off unless the owner sets it. */
function CardExtras({ slug, initial, connected, readOnly, onDone }: {
  slug: string; initial: PaymentExtras; connected: boolean; readOnly: boolean; onDone: (r: { ok: boolean; message?: string; error?: string }) => void;
}) {
  const [v, setV] = useState(initial);
  const [fee, setFee] = useState(String(initial.cardFeePercent || ''));
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const dirty = JSON.stringify(v) !== JSON.stringify(initial) || Number(fee || 0) !== initial.cardFeePercent;
  const save = () => start(async () => {
    const r = await savePaymentExtrasAction(slug, { ...v, cardFeePercent: fee || 0 });
    setErr(r.ok ? null : r.fieldErrors?.cardFeePercent ?? r.error);
    if (r.ok) onDone(r);
  });
  const rows: { key: keyof Omit<PaymentExtras, 'cardFeePercent'>; title: string; sub: string }[] = [
    { key: 'wallets', title: 'Apple Pay and Google Pay', sub: 'One tap on phones that have them. Same fees as cards.' },
    { key: 'bankDebit', title: 'Pay from a bank account', sub: 'Lower fees, good for big orders. The money takes a few business days to clear; the booking is confirmed when it does.' },
    { key: 'payLater', title: 'Pay later: Affirm, Afterpay, Klarna', sub: 'The customer pays in installments; you are paid in full right away. Shown only where the amount qualifies.' },
    { key: 'cashAppPay', title: 'Cash App Pay', sub: 'Customers pay from their Cash App balance.' },
  ];
  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-5">
      <div>
        <div className="text-sm font-semibold text-fg">More ways to pay through your card provider</div>
        <div className="text-[13px] text-fg-2">{connected ? 'Switch on what you want customers to see next to the card form.' : 'Connect cards first; these then appear next to the card form.'}</div>
      </div>
      <fieldset disabled={readOnly || !connected} className="flex min-w-0 flex-col gap-3 disabled:opacity-60">
        {rows.map((r) => (
          <Toggle key={r.key} checked={connected && v[r.key]} label={r.title} sub={r.sub} onChange={(on) => setV((p) => ({ ...p, [r.key]: on }))} />
        ))}
        <Field label="Card fee" htmlFor="card-fee" optional error={err ?? undefined}
          hint="Added on top of online card payments only (0 to 4%). Some states and card rules limit card fees, so check before you switch it on.">
          <Input id="card-fee" inputMode="decimal" value={fee} placeholder="No fee" onChange={(e) => setFee(e.target.value)} className="max-w-[160px]" />
        </Field>
        {Number(fee || 0) > 0 && (
          <Toggle checked={connected && v.refundCardFee} label="When refunding, give the card fee back by default"
            sub="You choose on every refund; this only sets what the refund screen starts with. Some states expect the fee back, so check your rules." onChange={(on) => setV((p) => ({ ...p, refundCardFee: on }))} />
        )}
        {!readOnly && connected && <Button size="sm" className="self-start" pending={pending} disabled={!dirty} onClick={save}>Save</Button>}
      </fieldset>
    </Card>
  );
}
