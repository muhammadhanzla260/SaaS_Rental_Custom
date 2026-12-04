'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { format, money, toMajorString } from '@rental/kernel';
import { AffixInput, Button, Card, CardHeader, Field, Input, Modal, Notice, Pill, Segmented, Select, Textarea, useToast } from '@/components/kit';
import type { ActionResult } from '@/lib/result';
import {
  abandonPaymentAction, finishTestThreeDsAction, keepDepositAction, payBookingAction, payFromDepositAction, refundPaymentAction, releaseDepositAction, secureDepositAction, stepUpAction,
} from '@/server/actions/booking-money';

export type MoneyPayment = {
  id: string; purpose: string; method: string; kind: string; status: string; amount: number; captured: number; refunded: number;
  card: string | null; receiptNumber: string | null; failureReason: string | null; createdAt: string; holdExpiresAt: string | null; releaseAfter: string | null;
};
export type MoneyDocument = { id: string; kind: 'tax_invoice' | 'credit_note' | 'receipt'; number: string; gross: number; issuedAt: string };
export type MoneyView = {
  currency: string; total: number; credited: number; owed: number; paid: number; balance: number; refunded: number;
  deposit: { amount: number; strategy: string; held: number; charged: number; secured: boolean; releaseDays: number };
  payments: MoneyPayment[]; documents: MoneyDocument[]; reconciled: boolean; open: boolean; depositOpen: boolean;
};

const PURPOSE: Record<string, string> = { rental: 'Rental', deposit: 'Deposit', extension: 'Extension', damage: 'Damage', tolls: 'Tolls', fines: 'Fines', fees: 'Fees', other: 'Payment' };
const METHOD: Record<string, string> = { card: 'Card', cash: 'Cash', bank_transfer: 'Bank transfer', broker: 'Broker', corporate: 'Company account' };
const STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'info' | 'neutral' }> = {
  pending: { label: 'Pending', tone: 'info' }, requires_action: { label: 'Waiting for bank check', tone: 'warning' }, authorized: { label: 'Held on card', tone: 'info' },
  succeeded: { label: 'Paid', tone: 'success' }, voided: { label: 'Released', tone: 'neutral' }, refunded: { label: 'Refunded', tone: 'neutral' },
  partially_refunded: { label: 'Part refunded', tone: 'warning' }, failed: { label: 'Failed', tone: 'danger' },
};
const DOC: Record<MoneyDocument['kind'], string> = { tax_invoice: 'Tax invoice', credit_note: 'Credit note', receipt: 'Receipt' };
const STRATEGY: Record<string, string> = { card_hold: 'held on the card', charge_refund: 'charged, then refunded after return', surcharge: 'not taken (surcharge instead)', none: 'not taken' };

/** Test mode: the gateway's test cards. Real card entry uses the gateway's hosted fields once it is connected. */
const TEST_CARDS = [
  { token: 'tok_visa', label: 'Visa •••• 4242 · approves' },
  { token: 'tok_mastercard', label: 'Mastercard •••• 4242 · approves' },
  { token: 'tok_3ds', label: 'Visa · asks for a bank check (3-D Secure)' },
  { token: 'tok_3ds_fail', label: 'Visa · bank check fails' },
  { token: 'tok_decline', label: 'Visa •••• 0002 · declined' },
  { token: 'tok_visa_gb', label: 'Visa issued in the UK · approves' },
];

const newKey = () => crypto.randomUUID();

type Dialog =
  | { kind: 'pay' }
  | { kind: 'deposit' }
  | { kind: 'refund'; p: MoneyPayment }
  | { kind: 'keep'; p: MoneyPayment }
  | { kind: 'release'; p: MoneyPayment }
  | null;

export function BookingMoney({ slug, reservationId, view, locale, canTake, canRefund, cardsOn = true }: { slug: string; reservationId: string; view: MoneyView; locale: string; canTake: boolean; canRefund: boolean; /** A card gateway is usable here (test gateway outside production, or PAYMENTS_TEST_MODE=1): QA JG-16. */ cardsOn?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [method, setMethod] = useState<'card' | 'cash' | 'bank_transfer'>(cardsOn ? 'card' : 'cash');
  const [card, setCard] = useState('tok_visa');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [key, setKey] = useState(newKey);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [threeDs, setThreeDs] = useState<string | null>(null);
  const [stepUp, setStepUp] = useState<null | (() => Promise<void>)>(null);
  const [password, setPassword] = useState('');

  const fm = (n: number) => format(money(n, view.currency), locale);
  const major = (n: number) => toMajorString(money(n, view.currency));

  function open(d: Exclude<Dialog, null>) {
    setErrors({});
    setReason('');
    setKey(newKey());
    setCard('tok_visa');
    if (d.kind === 'pay') {
      setAmount(major(view.balance));
      setMethod(cardsOn ? 'card' : 'cash');
    }
    if (d.kind === 'deposit') setMethod(cardsOn ? 'card' : 'cash');
    if (d.kind === 'refund') setAmount(major(d.p.captured - d.p.refunded));
    if (d.kind === 'keep') setAmount('');
    setDialog(d);
  }

  /** Run an action; a step-up request opens the password prompt and retries afterwards. */
  async function act<T>(fn: () => Promise<ActionResult<T>>, done: (r: { ok: true; data?: T; message?: string }) => void) {
    const r = await fn();
    if (!r.ok) {
      if (r.fieldErrors?.stepUp) {
        setPassword('');
        setStepUp(() => async () => act(fn, done));
        return;
      }
      setErrors(r.fieldErrors ?? {});
      toast(r.error, 'error');
      return;
    }
    done(r);
    router.refresh();
  }

  const close = () => setDialog(null);
  const depositLeft = Math.max(0, view.deposit.amount - view.deposit.held - view.deposit.charged);

  return (
    <Card className="flex flex-col gap-4 p-5" data-testid="booking-money">
      <CardHeader
        title="Payments"
        sub={cardsOn ? 'Test mode: test cards only, no real money moves.' : 'Card payments are not switched on yet: take cash or a bank transfer.'}
        actions={
          canTake && view.open ? (
            <div className="flex flex-wrap gap-2">
              {view.balance > 0 && <Button size="sm" onClick={() => open({ kind: 'pay' })}>Take payment</Button>}
              {view.balance > 0 && canRefund && (view.deposit.held > 0 || view.deposit.charged > 0) && !view.depositOpen && (
                <Button size="sm" variant="secondary" pending={pending} onClick={() => start(() => act(() => payFromDepositAction(slug, reservationId), (r) => toast(r.message ?? 'Paid from the deposit')))}>Pay from deposit</Button>
              )}
              {view.depositOpen && view.deposit.amount > 0 && !view.deposit.secured && <Button size="sm" variant="secondary" onClick={() => open({ kind: 'deposit' })}>Take deposit</Button>}
            </div>
          ) : undefined
        }
      />
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div><dt className="text-fg-3">Total</dt><dd className="mono font-semibold">{fm(view.total)}</dd></div>
        <div><dt className="text-fg-3">Paid</dt><dd className="mono font-semibold" data-testid="paid">{fm(view.paid)}</dd></div>
        <div><dt className="text-fg-3">Left to pay</dt><dd className={`mono font-semibold ${view.balance ? 'text-warning-fg' : 'text-success-fg'}`} data-testid="balance">{fm(view.balance)}</dd></div>
        <div>
          <dt className="text-fg-3">Deposit</dt>
          <dd className="mono font-semibold" data-testid="deposit">
            {view.deposit.amount === 0 ? 'None' : view.deposit.held ? `${fm(view.deposit.held)} held` : view.deposit.charged ? `${fm(view.deposit.charged)} taken` : `${fm(view.deposit.amount)} due`}
          </dd>
        </div>
      </dl>
      {view.deposit.amount > 0 && <p className="text-[13px] text-fg-2">The deposit is {STRATEGY[view.deposit.strategy] ?? view.deposit.strategy}, released {view.deposit.releaseDays} days after return (fines and tolls arrive late).</p>}
      {view.paid > view.owed && <Notice kind="warning">The customer has paid {fm(view.paid - Math.max(0, view.owed))} more than they owe{view.credited > 0 ? ' after the credit note' : ''}; refund it below.</Notice>}
      {!view.reconciled && <Notice kind="danger">The ledger does not match the payments on this booking. Ask an admin to check it before taking more money.</Notice>}

      {view.payments.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead><tr className="text-start text-[12px] uppercase tracking-wide text-fg-3"><th className="py-1 text-start font-semibold">What</th><th className="text-start font-semibold">How</th><th className="text-start font-semibold">Status</th><th className="text-end font-semibold">Amount</th><th /></tr></thead>
            <tbody>
              {view.payments.map((p) => {
                const st = STATUS[p.status] ?? { label: p.status, tone: 'neutral' as const };
                const live = p.captured - p.refunded;
                return (
                  <tr key={p.id} className="border-t border-subtle align-top" data-testid={`payment-${p.purpose}`}>
                    <td className="py-2">{PURPOSE[p.purpose] ?? p.purpose}{p.receiptNumber && <div className="mono text-[12px] text-fg-3">{p.receiptNumber}</div>}</td>
                    <td className="py-2">{p.card ?? METHOD[p.method] ?? p.method}{p.failureReason && <div className="text-[12px] text-danger-fg">{p.failureReason}</div>}</td>
                    <td className="py-2"><Pill tone={st.tone}>{st.label}</Pill></td>
                    <td className="mono py-2 text-end">{fm(p.amount)}{p.refunded > 0 && <div className="text-[12px] text-fg-3">−{fm(p.refunded)} refunded</div>}</td>
                    <td className="py-2 text-end">
                      {['pending', 'requires_action'].includes(p.status) && (
                        <div className="flex justify-end gap-1" data-testid="stuck-payment">
                          {p.status === 'requires_action' && <Button size="sm" variant="ghost" onClick={() => setThreeDs(p.id)}>Finish bank check</Button>}
                          <Button size="sm" variant="ghost" disabled={pending} onClick={() => start(() => act(() => abandonPaymentAction(slug, reservationId, p.id), () => toast('Attempt cancelled. Nothing was charged.')))}>Cancel attempt</Button>
                        </div>
                      )}
                      {canRefund && (
                        <div className="flex justify-end gap-1">
                          {p.purpose === 'deposit' && p.status === 'authorized' && (
                            <>
                              <Button size="sm" variant="ghost" onClick={() => open({ kind: 'keep', p })}>Keep part</Button>
                              <Button size="sm" variant="ghost" onClick={() => open({ kind: 'release', p })}>Release</Button>
                            </>
                          )}
                          {p.purpose === 'deposit' && live > 0 && <Button size="sm" variant="ghost" onClick={() => open({ kind: 'release', p })}>Release</Button>}
                          {p.purpose !== 'deposit' && live > 0 && <Button size="sm" variant="ghost" onClick={() => open({ kind: 'refund', p })}>Refund</Button>}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {view.documents.length > 0 && (
        <div>
          <p className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-fg-3">Documents</p>
          <ul className="flex flex-col gap-1 text-sm" data-testid="documents">
            {view.documents.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3">
                <Link href={`/print/${slug}/documents/${d.id}`} className="font-medium text-accent-text hover:underline" target="_blank">{DOC[d.kind]} <span className="mono">{d.number}</span></Link>
                <span className="mono text-fg-2">{d.kind === 'credit_note' ? '−' : ''}{fm(d.gross)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Take payment */}
      <Modal
        open={dialog?.kind === 'pay'}
        onClose={close}
        title="Take payment"
        sub={`${fm(view.balance)} left to pay.`}
        footer={
          <>
            <Button variant="secondary" onClick={close}>Cancel</Button>
            <Button
              pending={pending}
              onClick={() =>
                start(() =>
                  act(() => payBookingAction(slug, { reservationId, method, amount, token: card, key }), (r) => {
                    close();
                    if (r.data?.status === 'requires_action') setThreeDs(r.data.paymentId);
                    else toast(r.data?.receipt ? `Paid · receipt ${r.data.receipt}` : 'Paid');
                  }),
                )
              }
            >
              {method === 'card' ? 'Charge card' : 'Record payment'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Segmented label="Method" value={method} onChange={setMethod} options={[...(cardsOn ? [{ value: 'card' as const, label: 'Card' }] : []), { value: 'cash' as const, label: 'Cash' }, { value: 'bank_transfer' as const, label: 'Bank transfer' }]} />
          <Field label="Amount" htmlFor="pay-amount" error={errors.amount}>
            <AffixInput id="pay-amount" prefix={view.currency} inputMode="decimal" mono value={amount} invalid={!!errors.amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          {method === 'card' && (
            <Field label="Test card" htmlFor="pay-card" hint="Card numbers never reach our servers; the gateway returns a token.">
              <Select id="pay-card" value={card} onChange={(e) => setCard(e.target.value)}>{TEST_CARDS.map((c) => <option key={c.token} value={c.token}>{c.label}</option>)}</Select>
            </Field>
          )}
        </div>
      </Modal>

      {/* Deposit */}
      <Modal
        open={dialog?.kind === 'deposit'}
        onClose={close}
        title="Take the security deposit"
        sub={`${fm(depositLeft)} · ${STRATEGY[view.deposit.strategy] ?? ''}. A hold that would outlast the card's limit is charged and refunded instead.`}
        footer={
          <>
            <Button variant="secondary" onClick={close}>Cancel</Button>
            <Button pending={pending} onClick={() => start(() => act(() => secureDepositAction(slug, { reservationId, method: method === 'cash' ? 'cash' : 'card', token: card, key }), (r) => {
              close();
              if (r.data?.status === 'requires_action') setThreeDs(r.data.paymentId);
              else toast(r.data?.kind === 'hold' ? 'Deposit held on the card' : 'Deposit taken');
            }))}>
              {method === 'cash' ? 'Record cash deposit' : 'Take deposit'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Segmented label="Method" value={method === 'bank_transfer' ? 'card' : method} onChange={(v) => setMethod(v)} options={[...(cardsOn ? [{ value: 'card' as const, label: 'Card' }] : []), { value: 'cash' as const, label: 'Cash' }]} />
          {method === 'card' && (
            <Field label="Test card" htmlFor="dep-card"><Select id="dep-card" value={card} onChange={(e) => setCard(e.target.value)}>{TEST_CARDS.map((c) => <option key={c.token} value={c.token}>{c.label}</option>)}</Select></Field>
          )}
        </div>
      </Modal>

      {/* Refund */}
      <Modal
        open={dialog?.kind === 'refund'}
        onClose={close}
        title="Refund"
        sub={dialog?.kind === 'refund' ? `Up to ${fm(dialog.p.captured - dialog.p.refunded)} back to the ${dialog.p.method === 'card' ? 'card' : 'customer'}.` : ''}
        footer={
          <>
            <Button variant="secondary" onClick={close}>Cancel</Button>
            <Button variant="danger" pending={pending} disabled={!reason.trim()} onClick={() => dialog?.kind === 'refund' && start(() => act(() => refundPaymentAction(slug, { reservationId, paymentId: dialog.p.id, amount, reason, key }), () => { close(); toast('Refunded'); }))}>Refund</Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label="Amount" htmlFor="rf-amount" error={errors.amount}><AffixInput id="rf-amount" prefix={view.currency} inputMode="decimal" mono value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Reason" htmlFor="rf-reason"><Textarea id="rf-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </div>
      </Modal>

      {/* Keep part of a held deposit */}
      <Modal
        open={dialog?.kind === 'keep'}
        onClose={close}
        title="Keep part of the deposit"
        sub="Captures this much from the card hold; the rest of the hold is released."
        footer={
          <>
            <Button variant="secondary" onClick={close}>Cancel</Button>
            <Button variant="danger" pending={pending} onClick={() => dialog?.kind === 'keep' && start(() => act(() => keepDepositAction(slug, { reservationId, paymentId: dialog.p.id, amount }), () => { close(); toast('Kept from the deposit'); }))}>Keep</Button>
          </>
        }
      >
        <Field label="Amount to keep" htmlFor="keep-amount" error={errors.amount}><AffixInput id="keep-amount" prefix={view.currency} inputMode="decimal" mono value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      </Modal>

      {/* Release */}
      <Modal
        open={dialog?.kind === 'release'}
        onClose={close}
        title="Release the deposit"
        sub={dialog?.kind === 'release' ? (dialog.p.status === 'authorized' ? `The ${fm(dialog.p.amount)} hold on the card is cancelled.` : `${fm(dialog.p.captured - dialog.p.refunded)} is refunded.`) : ''}
        footer={
          <>
            <Button variant="secondary" onClick={close}>Cancel</Button>
            <Button pending={pending} onClick={() => dialog?.kind === 'release' && start(() => act(() => releaseDepositAction(slug, reservationId, dialog.p.id, key), () => { close(); toast('Deposit released'); }))}>Release deposit</Button>
          </>
        }
      >
        {dialog?.kind === 'release' && dialog.p.releaseAfter && new Date(dialog.p.releaseAfter) > new Date() && (
          <Notice kind="warning">The release date is {new Date(dialog.p.releaseAfter).toLocaleDateString(locale)}. Fines and tolls that arrive later can no longer be taken from this deposit.</Notice>
        )}
      </Modal>

      {/* Test 3-D Secure */}
      <Modal
        open={!!threeDs}
        onClose={() => setThreeDs(null)}
        title="Bank check (test)"
        sub="The card asks for 3-D Secure. In live mode the customer confirms in their banking app."
        footer={
          <>
            <Button variant="secondary" pending={pending} onClick={() => threeDs && start(() => act(() => finishTestThreeDsAction(slug, reservationId, threeDs, false), () => setThreeDs(null)).then(() => setThreeDs(null)))}>Fail the check</Button>
            <Button pending={pending} onClick={() => threeDs && start(() => act(() => finishTestThreeDsAction(slug, reservationId, threeDs, true), () => { setThreeDs(null); toast('Bank check passed'); }))}>Pass the check</Button>
          </>
        }
      >
        <p className="text-sm text-fg-2">Choose how the bank answers.</p>
      </Modal>

      {/* Step-up */}
      <Modal
        open={!!stepUp}
        onClose={() => setStepUp(null)}
        title="Confirm it is you"
        sub="Refunds and deposit changes need your password again (valid for 10 minutes)."
        footer={
          <>
            <Button variant="secondary" onClick={() => setStepUp(null)}>Cancel</Button>
            <Button
              pending={pending}
              disabled={!password}
              onClick={() =>
                start(async () => {
                  const r = await stepUpAction(slug, password);
                  if (!r.ok) return toast(r.error, 'error');
                  const retry = stepUp;
                  setStepUp(null);
                  await retry?.();
                })
              }
            >
              Confirm
            </Button>
          </>
        }
      >
        <Field label="Password" htmlFor="su-password"><Input id="su-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      </Modal>
    </Card>
  );
}
