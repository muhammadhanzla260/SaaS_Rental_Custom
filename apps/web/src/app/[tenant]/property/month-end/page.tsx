import Link from 'next/link';
import { listOwnerStatements, reconciliationOverview } from '@rental/property/server';
import { Card, CardHeader, EmptyState, Notice, PageTitle, Pill } from '@/components/kit/core';
import { approveReconciliationAction, importStatementAction, issueStatementsAction, matchAction, minimumFeesAction, prepareReconciliationAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { formRow, Page, Table, Text, today, usd } from '../ui';

export const metadata = { title: 'Month end' };

const lastMonth = (day: string) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);

export default async function MonthEndPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [{ months, openBank, openCash }, statements] = await Promise.all([reconciliationOverview(db, ctx.tenant.id), listOwnerStatements(db, ctx.tenant.id)]);
  const money = ctx.can('property.money');
  const approver = ctx.can('property.approve');

  return (
    <Page>
      <PageTitle title="Month end" sub="Match the trust account to the bank, have a second person approve it, then send owners their statements. Owners cannot be paid until last month is approved." />

      {money && (
        <Card className="p-4">
          <CardHeader title="Minimum management fee" sub="For a finished month: tops up your fee where the percentage came to less than the agreed minimum. Safe to run again." />
          <ActionForm action={minimumFeesAction.bind(null, slug)} submit="Charge minimum fees" variant="secondary" className={`mt-3 ${formRow}`} testId="minimum-form">
            <Text label="Month" name="period" id="feePeriod" type="month" defaultValue={lastMonth(today(ctx.tenant.timezone))} />
          </ActionForm>
        </Card>
      )}

      {money && (
        <Card className="p-4">
          <CardHeader title="1. Import the trust bank statement" sub="One line each: date,amount,description. Money in is positive, money out negative. No $ or thousands commas in amounts." />
          <ActionForm action={importStatementAction.bind(null, slug)} submit="Import" className="mt-3 flex flex-col items-start gap-3" testId="statement-form">
            <div className={formRow}>
              <Text label="Month" name="period" type="month" defaultValue={lastMonth(today(ctx.tenant.timezone))} />
              <Text label="Opening balance $" name="opening" inputMode="decimal" />
              <Text label="Closing balance $" name="closing" inputMode="decimal" />
            </div>
            <label className="flex w-full max-w-xl flex-col gap-1.5 text-[13px] font-semibold">Statement lines
              <textarea name="csv" rows={6} className="mono rounded-lg border border-control bg-surface p-2 text-sm font-normal" placeholder="2026-11-03,1800.00,Deposit" />
            </label>
          </ActionForm>
        </Card>
      )}

      {openBank.length > 0 && (
        <Card className="p-4" data-testid="unmatched">
          <CardHeader title="Bank lines not matched" sub="Tick the book lines that make up each one. One payment at the bank may cover several." />
          {openBank.map((b) => (
            <ActionForm key={b.id} action={matchAction.bind(null, slug)} submit="Match" variant="secondary" hidden={{ bankLineId: b.id }} className="mt-3 flex flex-col items-start gap-2 border-t border-subtle pt-3">
              <p className="text-sm font-semibold">{b.date} · {usd(b.amount)} · {b.description || 'no description'}</p>
              {openCash.filter((c) => Math.sign(Number(c.amount)) === Math.sign(Number(b.amount))).map((c) => (
                <label key={`${c.entryId}:${c.lineNo}`} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="cash" value={`${c.entryId}:${c.lineNo}`} /> {c.date} · {c.kind.replaceAll('_', ' ')} · {usd(c.amount)}
                </label>
              ))}
            </ActionForm>
          ))}
        </Card>
      )}

      <Card className="p-0">
        {months.length === 0 ? <EmptyState title="No bank statements yet" /> : (
          <Table head={['Month', 'Bank (adjusted)', 'Books', 'Owed to clients', 'Status', '']}>
            {months.map((m) => (
              <tr key={m.statementId}>
                <td className="mono">{m.period}</td>
                <td className="mono">{m.adjusted ? usd(m.adjusted) : '-'}</td>
                <td className="mono">{m.cash ? usd(m.cash) : '-'}</td>
                <td className="mono">{m.clients ? usd(m.clients) : '-'}</td>
                <td>
                  <Pill tone={m.status === 'approved' ? 'success' : 'warning'}>{m.status === 'approved' ? 'Approved' : m.id ? 'Prepared' : 'Imported'}</Pill>
                  {m.status === 'prepared' && (m.unmatched! > 0 || m.adjusted !== m.cash || m.assets !== m.clients) && (
                    <span className="block text-xs text-danger">Does not agree{m.unmatched ? `: ${m.unmatched} bank line(s) unmatched` : ''}</span>
                  )}
                </td>
                <td>
                  <div className="flex flex-wrap gap-2">
                    {m.status !== 'approved' && money && <ActionForm action={prepareReconciliationAction.bind(null, slug)} submit="Prepare" variant="secondary" hidden={{ statementId: m.statementId }} />}
                    {m.status === 'prepared' && approver && m.preparedBy !== ctx.user.id && (
                      <ActionForm action={approveReconciliationAction.bind(null, slug)} submit="Approve month" hidden={{ id: m.id! }} confirm={`Approve ${m.period}? The month is then closed for good.`} />
                    )}
                    {m.status === 'prepared' && m.preparedBy === ctx.user.id && <span className="text-xs text-fg-2">A second person approves</span>}
                    {m.status === 'approved' && money && <ActionForm action={issueStatementsAction.bind(null, slug)} submit="Issue owner statements" variant="secondary" hidden={{ period: m.period }} />}
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-0">
        {statements.length === 0 ? <div className="p-4"><Notice>Owner statements appear here after a month is approved. They never change once issued.</Notice></div> : (
          <Table head={['Month', 'Owner', 'Rent', 'Fees', 'Paid out', 'Balance']}>
            {statements.map((s) => (
              <tr key={s.id}>
                <td className="mono">{s.period}</td>
                <td><Link href={`/${slug}/property/month-end/${s.id}`} className="font-medium text-accent-text hover:underline">{s.owner}</Link></td>
                <td className="mono">{usd(s.receipts)}</td><td className="mono">{usd(s.fees)}</td><td className="mono">{usd(s.payouts)}</td><td className="mono font-semibold">{usd(s.ending)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </Page>
  );
}
