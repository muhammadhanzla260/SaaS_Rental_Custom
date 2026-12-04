'use client';

import { useRouter } from 'next/navigation';
import { AlertTriangle, Check, RefreshCw } from 'lucide-react';
import { useEffect, useState, useTransition } from 'react';
import { Button, Card, Field, Input, Notice, PageTitle, Pill, Select, Toggle, useToast } from '@/components/kit';
import { SupportContact } from '@/components/shell/support';
import { PageBody, Topbar } from '@/components/shell/app-shell';
import { useConnectTab } from '@/components/use-connect-tab';
import {
  disconnectQuickbooksAction, quickbooksAccountsAction, saveAccountingSettingsAction, startQuickbooksAction, syncQuickbooksNowAction,
} from '@/server/actions/accounting';

type Settings = { incomeAccountId?: string; depositAccountId?: string; giftCardAccountId?: string; taxAccountId?: string; syncFrom?: string; enabled: boolean };
type Account = { id: string; name: string; type: string; subType: string | null };
type LogRow = { id: string; at: string; entity: string; label: string | null; action: string; ok: boolean; message: string | null };

export function AccountingSettingsView({ slug, configured, readOnly, result, connection, log }: {
  slug: string; configured: boolean; readOnly: boolean; result: { kind: 'success' | 'warning' | 'danger'; text: string } | null;
  connection: { companyName: string | null; environment: string; status: string; settings: Settings; lastSyncAt: string | null; lastError: string | null } | null;
  log: LogRow[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [s, setS] = useState<Settings>(connection?.settings ?? { enabled: false });
  const done = (r: { ok: boolean; message?: string; error?: string }) => { if (r.ok) { if (r.message) toast(r.message); router.refresh(); } else toast(r.error ?? 'Something went wrong.', 'error'); };

  // QuickBooks opens in a new tab so the app stays open; this page updates itself when it is done.
  const openConnect = useConnectTab({ channel: `qbo:${slug}`, param: 'qbo', result, start, label: 'QuickBooks' });
  const connect = () => openConnect(() => startQuickbooksAction(slug), done);

  useEffect(() => {
    if (!connection || connection.status === 'needs_attention') return;
    quickbooksAccountsAction(slug).then((r) => (r.ok ? setAccounts(r.data ?? []) : toast(r.error, 'error')));
  }, [connection?.companyName]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (key: keyof Settings, label: string, hint: string, filter: (a: Account) => boolean, optional = false) => (
    <Field label={label} htmlFor={`qb-${key}`} hint={hint} optional={optional}>
      <Select id={`qb-${key}`} value={(s[key] as string) ?? ''} disabled={readOnly || !accounts} onChange={(e) => setS((p) => ({ ...p, [key]: e.target.value || undefined }))}>
        <option value="">{accounts ? (optional ? 'Not used' : 'Choose…') : 'Loading accounts…'}</option>
        {(accounts ?? []).filter(filter).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </Select>
    </Field>
  );

  return (
    <>
      <Topbar crumbs={[{ label: 'Settings', href: `/${slug}/settings` }, { label: 'Accounting' }]} />
      <PageBody wide>
        <PageTitle title="Accounting" sub="Send invoices, payments and refunds to QuickBooks automatically, so nobody types them in twice." />
        {result && <Notice kind={result.kind} className="mb-6">{result.text}</Notice>}
        <p className="mb-6 text-[13px] text-fg-2">Trouble with QuickBooks? <SupportContact /> If the sync log shows an intuit_tid, include it.</p>

        {!connection ? (
          <Card className="flex max-w-3xl flex-col gap-4 p-5 sm:p-6">
            <div>
              <h2 className="text-base font-bold text-fg">QuickBooks Online</h2>
              <p className="mt-1 text-[13px] text-fg-2">You sign in on QuickBooks' own page and approve. Rent Hatch never sees your QuickBooks password. Nothing is sent until you choose your accounts and switch sending on.</p>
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
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-bold text-fg">{connection.companyName ?? 'QuickBooks company'}</h2>
                  <Pill tone={connection.status === 'active' ? 'success' : 'warning'}>{connection.status === 'active' ? 'Connected' : 'Needs you to connect again'}</Pill>
                  {connection.environment === 'sandbox' && <Pill tone="warning">Sandbox</Pill>}
                </div>
                <p className="mt-1 text-[13px] text-fg-2">
                  {connection.lastSyncAt ? `Last sent ${new Date(connection.lastSyncAt).toLocaleString()}.` : 'Nothing sent yet.'}
                  {connection.lastError ? ` ${connection.lastError}` : ''}
                </p>
              </div>
              {!readOnly && (
                <div className="flex flex-wrap gap-2">
                  {connection.status !== 'active' && <Button size="sm" onClick={connect}>Connect again</Button>}
                  <Button size="sm" variant="secondary" icon={<RefreshCw className="size-4" />} pending={pending} disabled={!connection.settings.enabled} onClick={() => start(async () => done(await syncQuickbooksNowAction(slug)))}>Sync now</Button>
                  <Button size="sm" variant="secondary" disabled={pending} onClick={() => start(async () => done(await disconnectQuickbooksAction(slug)))}>Disconnect</Button>
                </div>
              )}
            </Card>

            <Card className="flex flex-col gap-4 p-5 sm:p-6">
              <div>
                <h2 className="text-base font-bold text-fg">Where things go in QuickBooks</h2>
                <p className="mt-1 text-[13px] text-fg-2">Ask your accountant if unsure. Each booked order becomes an invoice; payments are applied to it; refunds become refund receipts.</p>
              </div>
              <fieldset disabled={readOnly} className="grid min-w-0 gap-4 sm:grid-cols-2">
                {pick('incomeAccountId', 'Income from rentals', 'Rentals, travel fees and damage waivers are booked here.', (a) => a.type === 'Income' || a.type === 'Other Income')}
                {pick('depositAccountId', 'Where payments go', 'Usually Undeposited Funds, or your bank account.', (a) => a.type === 'Bank' || a.type === 'Other Current Asset', true)}
                {pick('taxAccountId', 'Sales tax you collect', 'Usually a sales tax liability account. Leave empty to book it with income.', (a) => a.type === 'Other Current Liability' || a.type === 'Income', true)}
                {pick('giftCardAccountId', 'Gift cards', 'A liability account for gift cards. Leave empty to skip gift card payments.', (a) => a.type === 'Other Current Liability', true)}
                <Field label="Send from" htmlFor="qb-from" hint="Orders, payments and refunds from this date on.">
                  <Input id="qb-from" type="date" value={s.syncFrom ?? ''} onChange={(e) => setS((p) => ({ ...p, syncFrom: e.target.value || undefined }))} />
                </Field>
              </fieldset>
              <Toggle checked={s.enabled} disabled={readOnly} onChange={(on) => setS((p) => ({ ...p, enabled: on }))} label="Send to QuickBooks automatically"
                sub="Every 10 minutes. Tax is sent as Rent Hatch charged it, so QuickBooks totals always match." />
              {!readOnly && <Button className="self-start" pending={pending} onClick={() => start(async () => done(await saveAccountingSettingsAction(slug, s)))}>Save</Button>}
            </Card>

            <Card className="p-0">
              <h2 className="px-5 pt-5 text-base font-bold text-fg">What was sent</h2>
              {log.length === 0 ? <p className="p-5 text-[13px] text-fg-2">Nothing yet.</p> : (
                <ul className="divide-y divide-subtle">
                  {log.map((l) => (
                    <li key={l.id} className="flex items-start gap-3 px-5 py-3 text-sm">
                      {l.ok ? <Check className="mt-0.5 size-4 shrink-0 text-success-fg" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning-fg" />}
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-fg">{l.label ?? l.entity} <span className="font-normal text-fg-3">· {l.action}</span></div>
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
