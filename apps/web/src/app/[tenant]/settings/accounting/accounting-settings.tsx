'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Check, ChevronDown, RefreshCw, RotateCcw, Sparkles } from 'lucide-react';
import { useEffect, useState, useTransition } from 'react';
import { Button, Card, CardHeader, Field, Input, Kpi, Notice, PageTitle, Pill, Progress, Select, Toggle, useToast } from '@rental/ui';
import { SupportContact } from '@rental/ui/legal';
import { PageBody, Topbar } from '@rental/ui/shell';
import { useConnectTab } from '@/components/use-connect-tab';
import { QuickbooksImportCard } from './import-card';
import {
  backfillQuickbooksAction, disconnectQuickbooksAction, quickbooksAccountsAction, recheckQuickbooksSetupAction, retryQuickbooksAction, saveAccountingSettingsAction,
  startQuickbooksAction, syncQuickbooksNowAction,
} from '@/server/actions/accounting';

type AccountKey =
  | 'incomeAccountId' | 'feeAccountId' | 'waiverAccountId' | 'discountAccountId' | 'depositAccountId' | 'refundAccountId' | 'taxAccountId' | 'giftCardAccountId' | 'tipsAccountId' | 'cardFeeAccountId';
type Settings = Partial<Record<AccountKey, string>> & { syncFrom?: string; enabled: boolean };
type Account = { id: string; name: string; type: string; subType: string | null };
type LogRow = { id: string; at: string; entity: string; label: string | null; action: string; ok: boolean; message: string | null };
type Attention = { entity: string; localId: string; label: string; error: string | null; attempts: number; nextAttemptAt: string };
type Health = { synced: Record<string, number>; waiting: number; attention: Attention[] };

const ACCOUNTS: { key: AccountKey; label: string; hint: string; types: string[]; optional?: boolean }[] = [
  { key: 'incomeAccountId', label: 'Rental income', hint: 'Every product and custom line.', types: ['Income', 'Other Income'] },
  { key: 'feeAccountId', label: 'Fee income', hint: 'Travel, event location, setup surface, overtime and misc fees.', types: ['Income', 'Other Income'] },
  { key: 'waiverAccountId', label: 'Damage waiver', hint: 'The damage waiver customers pay.', types: ['Income', 'Other Income'] },
  { key: 'discountAccountId', label: 'Discounts given', hint: 'Discounts, coupons and credits used on orders.', types: ['Income', 'Other Income', 'Expense'] },
  { key: 'depositAccountId', label: 'Where payments go', hint: 'Undeposited Funds, or a bank account.', types: ['Bank', 'Other Current Asset'] },
  { key: 'refundAccountId', label: 'Where refunds come from', hint: 'Empty: the same account payments go to.', types: ['Bank', 'Other Current Asset', 'Credit Card'], optional: true },
  { key: 'taxAccountId', label: 'Sales tax collected', hint: 'A liability: tax you owe the state.', types: ['Other Current Liability'] },
  { key: 'giftCardAccountId', label: 'Gift cards', hint: 'A liability until the card is used.', types: ['Other Current Liability'] },
  { key: 'tipsAccountId', label: 'Tips owed to crew', hint: 'A liability until the crew is paid.', types: ['Other Current Liability'] },
  { key: 'cardFeeAccountId', label: 'Card fee income', hint: 'The card fee customers pay on top.', types: ['Income', 'Other Income'] },
];

const fixHref = (slug: string, a: Attention) =>
  a.entity === 'order' ? `/${slug}/orders/${a.localId}` : a.entity === 'customer' ? `/${slug}/customers?id=${a.localId}` : a.entity === 'product' ? `/${slug}/products/${a.localId}` : null;

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString();
};

export function AccountingSettingsView({ slug, configured, readOnly, result, connection, health, log }: {
  slug: string; configured: boolean; readOnly: boolean; result: { kind: 'success' | 'warning' | 'danger'; text: string } | null;
  connection: {
    companyName: string | null; environment: string; status: string; settings: Settings; lastSyncAt: string | null; lastError: string | null;
    setupAt: string | null; made: { kind: string; name: string; created: boolean }[];
  } | null;
  health: Health;
  log: LogRow[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [s, setS] = useState<Settings>(connection?.settings ?? { enabled: true });
  const [from, setFrom] = useState('');
  const [progress, setProgress] = useState<{ total: number; left: number } | null>(null);
  const done = (r: { ok: boolean; message?: string; error?: string }) => { if (r.ok) { if (r.message) toast(r.message); router.refresh(); } else toast(r.error ?? 'Something went wrong.', 'error'); };

  // QuickBooks opens in a new tab so the app stays open; this page updates itself when it is done.
  const openConnect = useConnectTab({ channel: `qbo:${slug}`, param: 'qbo', result, start, label: 'QuickBooks' });
  const connect = () => openConnect(() => startQuickbooksAction(slug), done);

  // Just connected: setup runs in the background for a few seconds. Refresh until it is there.
  useEffect(() => {
    if (!connection || connection.setupAt || connection.status !== 'active') return;
    const t = setInterval(() => router.refresh(), 4000);
    const stop = setTimeout(() => clearInterval(t), 90_000);
    return () => { clearInterval(t); clearTimeout(stop); };
  }, [connection?.setupAt, connection?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!advanced || accounts || !connection || connection.status === 'needs_attention') return;
    quickbooksAccountsAction(slug).then((r) => (r.ok ? setAccounts(r.data ?? []) : toast(r.error, 'error')));
  }, [advanced]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Send past records: queue, then send in rounds (each one request) until nothing is waiting. */
  const backfill = () => start(async () => {
    const q = await backfillQuickbooksAction(slug, from);
    if (!q.ok) { toast(q.error, 'error'); return; }
    const total = q.data?.queued ?? 0;
    if (!total) { toast(q.message ?? 'Nothing to send.'); return; }
    setProgress({ total, left: total });
    let last = Infinity;
    for (let round = 0; round < 60; round++) {
      const r = await syncQuickbooksNowAction(slug);
      if (!r.ok) { toast(r.error, 'error'); break; }
      const left = r.data?.waiting ?? 0;
      setProgress({ total, left });
      if (left === 0 || left >= last) break; // done, or only records that need attention are left
      last = left;
    }
    toast('Past records sent. Anything that needs you is listed under "Needs attention".');
    router.refresh();
    setTimeout(() => setProgress(null), 4000);
  });

  const synced = Object.entries(health.synced).filter(([k]) => ['customer', 'product', 'invoice', 'payment', 'refund', 'sales_receipt'].includes(k));
  const syncedTotal = synced.reduce((n, [, v]) => n + v, 0);
  const WORD: Record<string, string> = { customer: 'customers', product: 'products', invoice: 'invoices', payment: 'payments', refund: 'refunds', sales_receipt: 'gift card sales' };

  return (
    <>
      <Topbar crumbs={[{ label: 'Settings', href: `/${slug}/settings` }, { label: 'Accounting' }]} />
      <PageBody wide>
        <PageTitle title="Accounting" sub="Rent Hatch keeps QuickBooks up to date by itself: customers, products, invoices, payments, refunds and gift cards." />
        {result && <Notice kind={result.kind} className="mb-6">{result.text}</Notice>}
        <p className="mb-6 text-[13px] text-fg-2">Trouble with QuickBooks? <SupportContact /> If the log shows an intuit_tid, include it.</p>

        {!connection ? (
          <Card className="flex max-w-3xl flex-col gap-4 p-5 sm:p-6">
            <div>
              <h2 className="text-base font-bold text-fg">QuickBooks Online</h2>
              <p className="mt-1 text-[13px] text-fg-2">
                Connect, and you are done. Rent Hatch creates the accounts and items it needs in QuickBooks, then sends every booked order, payment and refund from today on.
                You sign in on QuickBooks' own page; Rent Hatch never sees your QuickBooks password.
              </p>
            </div>
            {configured ? (
              !readOnly && <Button className="self-start" pending={pending} onClick={connect}>Connect QuickBooks</Button>
            ) : (
              <Notice kind="info">QuickBooks is not set up on this server yet. Ask your Rent Hatch admin to add the QuickBooks app keys.</Notice>
            )}
            <p className="text-[13px] text-fg-2">Not using QuickBooks sync? You can still record money paid through a QuickBooks invoice as a <strong>QuickBooks Payment</strong> on any order.</p>
          </Card>
        ) : (
          <div className="flex max-w-4xl flex-col gap-6">
            <Card className="flex flex-wrap items-center justify-between gap-3 p-5">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-bold text-fg">{connection.companyName ?? 'QuickBooks company'}</h2>
                  <Pill tone={connection.status === 'active' ? 'success' : 'warning'}>{connection.status === 'active' ? 'Connected' : 'Needs you to connect again'}</Pill>
                  {!connection.settings.enabled && <Pill tone="warning">Sending paused</Pill>}
                  {connection.environment === 'sandbox' && <Pill tone="warning">Sandbox</Pill>}
                </div>
                <p className="mt-1 text-[13px] text-fg-2">
                  {connection.lastSyncAt ? `Last sent ${ago(connection.lastSyncAt)}.` : connection.setupAt ? 'Nothing sent yet.' : 'Setting QuickBooks up…'}
                  {connection.lastError ? ` ${connection.lastError}` : ''}
                </p>
              </div>
              {!readOnly && (
                <div className="flex flex-wrap gap-2">
                  {connection.status !== 'active' && <Button size="sm" onClick={connect}>Connect again</Button>}
                  <Button size="sm" variant="secondary" icon={<RefreshCw className="size-4" />} pending={pending} disabled={!connection.settings.enabled}
                    onClick={() => start(async () => done(await syncQuickbooksNowAction(slug)))}>Sync now</Button>
                  <Button size="sm" variant="secondary" disabled={pending} onClick={() => start(async () => done(await disconnectQuickbooksAction(slug)))}>Disconnect</Button>
                </div>
              )}
            </Card>

            {/* Health: in sync, waiting, needs attention */}
            <div className="grid gap-3 sm:grid-cols-3">
              <Kpi label="In sync" value={syncedTotal} tone="success" sub={synced.length ? synced.map(([k, v]) => `${v} ${WORD[k] ?? k}`).join(' · ') : 'Nothing sent yet'} />
              <Kpi label="Waiting" value={health.waiting} tone={health.waiting ? 'info' : undefined} sub={health.waiting ? 'Goes with the next sync' : 'Nothing waiting'} />
              <Kpi label="Needs attention" value={health.attention.length} tone={health.attention.length ? 'danger' : undefined} sub={health.attention.length ? 'See below' : 'All good'} />
            </div>

            {health.attention.length > 0 && (
              <Card className="p-0">
                <CardHeader className="px-5 pt-5" title="Needs attention" sub="QuickBooks refused these. Rent Hatch tries again by itself (1, 2, 4… minutes); fix the record if the reason says so, then press Retry."
                  actions={!readOnly && <Button size="sm" icon={<RotateCcw className="size-4" />} pending={pending} onClick={() => start(async () => done(await retryQuickbooksAction(slug)))}>Retry now</Button>} />
                <ul className="mt-3 divide-y divide-subtle">
                  {health.attention.map((a) => {
                    const href = fixHref(slug, a);
                    return (
                      <li key={`${a.entity}:${a.localId}`} className="flex items-start gap-3 px-5 py-3 text-sm">
                        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning-fg" />
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-fg">{a.label}</div>
                          {a.error && <div className="break-words text-[13px] text-fg-2">{a.error}</div>}
                          <div className="text-[12px] text-fg-3">Tried {a.attempts} time{a.attempts === 1 ? '' : 's'} · next try {new Date(a.nextAttemptAt).toLocaleTimeString()}</div>
                        </div>
                        {href && <Link href={href} className="shrink-0 text-[13px] font-semibold text-accent-text hover:underline">Fix</Link>}
                      </li>
                    );
                  })}
                </ul>
              </Card>
            )}

            {!readOnly && (
              <Card className="flex flex-col gap-4 p-5 sm:p-6">
                <CardHeader title="Send past records" sub={`Sending covers everything from ${connection.settings.syncFrom ?? 'the day you connected'}. To bring older orders, payments and refunds into QuickBooks, choose where to start.`} />
                <div className="flex flex-wrap items-end gap-3">
                  <Field label="From" htmlFor="qb-backfill">
                    <Input id="qb-backfill" type="date" value={from} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setFrom(e.target.value)} />
                  </Field>
                  <Button pending={pending && !!progress} disabled={!from || pending || !connection.settings.enabled} onClick={backfill}>Send past records</Button>
                </div>
                {progress && (
                  <div className="flex flex-col gap-1.5">
                    <Progress value={progress.total ? ((progress.total - progress.left) / progress.total) * 100 : 100} label="Sending past records" />
                    <span className="text-[13px] text-fg-2">{progress.total - progress.left} of {progress.total} sent</span>
                  </div>
                )}
              </Card>
            )}

            {!readOnly && connection.setupAt && connection.status === 'active' && <QuickbooksImportCard slug={slug} />}

            <Card className="flex flex-col gap-3 p-5 sm:p-6">
              <CardHeader title={<span className="inline-flex items-center gap-2"><Sparkles className="size-4 text-accent-text" />Rent Hatch set up QuickBooks for you</span>}
                sub={connection.setupAt ? `Checked ${ago(connection.setupAt)}. Each product is its own item, so QuickBooks' sales-by-product reports work. Tax is sent exactly as Rent Hatch charged it.` : 'Setting up… this takes a few seconds after connecting.'}
                actions={!readOnly && connection.setupAt && <Button size="sm" variant="secondary" pending={pending} onClick={() => start(async () => done(await recheckQuickbooksSetupAction(slug)))}>Check setup again</Button>} />
              {connection.made.length > 0 && (
                <div className="grid gap-4 sm:grid-cols-2">
                  {(['account', 'item'] as const).map((kind) => (
                    <div key={kind}>
                      <h3 className="mb-1.5 text-[13px] font-semibold text-fg-2">{kind === 'account' ? 'Accounts' : 'Items'}</h3>
                      <ul className="flex flex-col gap-1">
                        {connection.made.filter((m) => m.kind === kind).map((m) => (
                          <li key={m.name} className="flex items-center gap-2 text-sm text-fg">
                            <Check className="size-3.5 shrink-0 text-success-fg" />
                            <span className="min-w-0 flex-1 truncate">{m.name}</span>
                            <span className="text-[12px] text-fg-3">{m.created ? 'created' : 'already there'}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
              {connection.made.filter((m) => m.kind === 'company').map((m) => <p key={m.name} className="text-[13px] text-fg-2">{m.name}.</p>)}
            </Card>

            <Card className="flex flex-col gap-4 p-5 sm:p-6">
              <button type="button" className="flex items-center justify-between text-left" onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced}>
                <span>
                  <span className="block text-base font-bold text-fg">Advanced</span>
                  <span className="mt-1 block text-[13px] text-fg-2">Already filled in. Change an account only if your accountant asks; pause sending; change the start date.</span>
                </span>
                <ChevronDown className={`size-5 shrink-0 text-fg-3 transition-transform ${advanced ? 'rotate-180' : ''}`} />
              </button>
              {advanced && (
                <>
                  <fieldset disabled={readOnly} className="grid min-w-0 gap-4 sm:grid-cols-2">
                    {ACCOUNTS.map((a) => (
                      <Field key={a.key} label={a.label} htmlFor={`qb-${a.key}`} hint={a.hint} optional={a.optional}>
                        <Select id={`qb-${a.key}`} value={s[a.key] ?? ''} disabled={readOnly || !accounts} onChange={(e) => setS((p) => ({ ...p, [a.key]: e.target.value || undefined }))}>
                          <option value="">{accounts ? (a.optional ? 'Same as payments' : 'Choose…') : 'Loading accounts…'}</option>
                          {(accounts ?? []).filter((x) => a.types.includes(x.type) || x.id === s[a.key]).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </Select>
                      </Field>
                    ))}
                    <Field label="Send from" htmlFor="qb-from" hint="Orders, payments and refunds from this date on.">
                      <Input id="qb-from" type="date" value={s.syncFrom ?? ''} onChange={(e) => setS((p) => ({ ...p, syncFrom: e.target.value || undefined }))} />
                    </Field>
                  </fieldset>
                  <Toggle checked={s.enabled} disabled={readOnly} onChange={(on) => setS((p) => ({ ...p, enabled: on }))} label="Send to QuickBooks"
                    sub="Off pauses sending; changes wait and go when you switch it back on." />
                  {!readOnly && <Button className="self-start" pending={pending} onClick={() => start(async () => done(await saveAccountingSettingsAction(slug, s)))}>Save</Button>}
                </>
              )}
            </Card>

            <Card className="p-0">
              <h2 className="px-5 pt-5 text-base font-bold text-fg">What was sent</h2>
              {log.length === 0 ? <p className="p-5 text-[13px] text-fg-2">Nothing yet.</p> : (
                <ul className="divide-y divide-subtle">
                  {log.map((l) => (
                    <li key={l.id} className="flex items-start gap-3 px-5 py-3 text-sm">
                      {l.ok ? <Check className="mt-0.5 size-4 shrink-0 text-success-fg" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning-fg" />}
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-fg">{l.label ?? l.entity} <span className="font-normal text-fg-3">· {l.entity.replace('_', ' ')} {l.action}</span></div>
                        {l.message && <div className="break-words text-[13px] text-fg-2">{l.message}</div>}
                      </div>
                      <time className="shrink-0 text-[12px] text-fg-3">{new Date(l.at).toLocaleString()}</time>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        )}
      </PageBody>
    </>
  );
}
