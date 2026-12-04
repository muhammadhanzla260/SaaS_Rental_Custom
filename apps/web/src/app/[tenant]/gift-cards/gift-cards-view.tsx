'use client';

import { useRouter } from 'next/navigation';
import { Gift, Search } from 'lucide-react';
import { useState, useTransition } from 'react';
import { GIFT_CARD_PAID_BY } from '@rental/core';
import { Button, Card, EmptyState, Field, Input, Kpi, Notice, PageTitle, Pill, Select, useToast } from '@/components/kit';
import { PageBody, Topbar } from '@/components/shell/app-shell';
import { checkGiftCardAction, issueGiftCardAction, voidGiftCardAction } from '@/server/actions/gift-cards';

export type GiftCardRow = {
  id: string; code: string; initial: string; balance: string; balanceCents: number; recipient: string; paidBy: string;
  validUntil: string | null; status: 'Active' | 'Used up' | 'Expired' | 'Cancelled'; created: string;
};

const TONE = { Active: 'success', 'Used up': 'neutral', Expired: 'warning', Cancelled: 'danger' } as const;

export function GiftCardsView({ slug, rows, outstanding, totals, canIssue, canVoid, readOnly }: {
  slug: string; rows: GiftCardRow[]; outstanding: string; totals: { issued: number; active: number }; canIssue: boolean; canVoid: boolean; readOnly: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [form, setForm] = useState({ amount: '', recipientName: '', recipientEmail: '', paidBy: 'cash', validUntil: '', note: '' });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [issued, setIssued] = useState<string | null>(null);
  const [lookup, setLookup] = useState('');
  const [found, setFound] = useState<string | null>(null);
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const issue = () => start(async () => {
    const r = await issueGiftCardAction(slug, form);
    if (!r.ok) { setErrs(r.fieldErrors ?? {}); if (!r.fieldErrors) toast(r.error, 'error'); return; }
    setErrs({});
    setIssued(r.data!.code);
    setForm({ amount: '', recipientName: '', recipientEmail: '', paidBy: 'cash', validUntil: '', note: '' });
    toast(r.message ?? 'Gift card ready.');
    router.refresh();
  });

  return (
    <>
      <Topbar crumbs={[{ label: 'Gift cards' }]} />
      <PageBody wide>
        <PageTitle title="Gift cards" sub="Sell or give a gift card. Customers use the code on their quote page, or staff use it on the order." />
        <div className="mb-6 grid gap-3 sm:grid-cols-3">
          <Kpi label="Active cards" value={totals.active} />
          <Kpi label="Balance still to be used" value={outstanding} sub="What customers can still spend" />
          <Kpi label="Cards issued" value={totals.issued} sub={totals.issued > rows.length ? `Newest ${rows.length} listed; use Check a balance for any code` : undefined} />
        </div>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
          <Card className="p-0">
            {rows.length === 0 ? (
              <EmptyState icon={<Gift className="size-6" />} title="No gift cards yet" sub="Issue the first one on the right." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-start text-[12px] uppercase tracking-[0.06em] text-fg-3">
                    <tr className="border-b border-subtle">{['Code', 'For', 'Value', 'Left', 'Status', ''].map((h) => <th key={h} className="px-4 py-3 text-start font-semibold">{h}</th>)}</tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id} className="border-b border-subtle last:border-0">
                        <td className="mono px-4 py-3 font-semibold text-fg">{r.code}</td>
                        <td className="px-4 py-3 text-fg-2">{r.recipient || '—'}</td>
                        <td className="mono px-4 py-3">{r.initial}</td>
                        <td className="mono px-4 py-3 font-semibold">{r.balance}</td>
                        <td className="px-4 py-3"><Pill tone={TONE[r.status]}>{r.status}</Pill></td>
                        <td className="px-4 py-3 text-end">
                          {canVoid && !readOnly && r.status === 'Active' && (
                            <button type="button" className="text-[13px] font-semibold text-danger hover:underline" disabled={pending}
                              onClick={() => start(async () => { const x = await voidGiftCardAction(slug, r.id); toast(x.ok ? x.message ?? 'Cancelled.' : x.error, x.ok ? undefined : 'error'); router.refresh(); })}>Cancel card</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <div className="flex flex-col gap-4">
            {canIssue && !readOnly && (
              <Card className="flex flex-col gap-4 p-5">
                <h2 className="text-base font-bold text-fg">Issue a gift card</h2>
                {issued && <Notice kind="success">Code <span className="mono font-bold">{issued}</span>. Give it to the customer; it works on any quote.</Notice>}
                <Field label="Amount" htmlFor="gc-amount" error={errs.amount}><Input id="gc-amount" inputMode="decimal" value={form.amount} invalid={!!errs.amount} onChange={(e) => set('amount', e.target.value)} placeholder="50.00" /></Field>
                <Field label="Paid by" htmlFor="gc-paid">
                  <Select id="gc-paid" value={form.paidBy} onChange={(e) => set('paidBy', e.target.value)}>{GIFT_CARD_PAID_BY.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</Select>
                </Field>
                <Field label="For (name)" htmlFor="gc-name" optional><Input id="gc-name" value={form.recipientName} onChange={(e) => set('recipientName', e.target.value)} /></Field>
                <Field label="Their email" htmlFor="gc-email" optional error={errs.recipientEmail}><Input id="gc-email" type="email" value={form.recipientEmail} onChange={(e) => set('recipientEmail', e.target.value)} /></Field>
                <Field label="Use by" htmlFor="gc-until" optional hint="Leave empty for no expiry. Some states limit gift card expiry."><Input id="gc-until" type="date" value={form.validUntil} onChange={(e) => set('validUntil', e.target.value)} /></Field>
                <Button pending={pending} onClick={issue} icon={<Gift className="size-4" />}>Issue gift card</Button>
              </Card>
            )}
            <Card className="flex flex-col gap-3 p-5">
              <h2 className="text-base font-bold text-fg">Check a balance</h2>
              <div className="flex gap-2">
                <Input aria-label="Gift card code" value={lookup} placeholder="GC-ABCD-2345" onChange={(e) => setLookup(e.target.value)} />
                <Button variant="secondary" icon={<Search className="size-4" />} disabled={!lookup || pending}
                  onClick={() => start(async () => { const r = await checkGiftCardAction(slug, lookup); setFound(r.ok ? `${r.data!.code}: ${r.data!.balance} left${r.data!.problem ? ` · ${r.data!.problem}` : ''}` : r.error); })}>Check</Button>
              </div>
              {found && <p className="text-sm text-fg-2">{found}</p>}
            </Card>
          </div>
        </div>
      </PageBody>
    </>
  );
}
