import Link from 'next/link';
import { feedStatementLines, listMonthReopens, listOwnerStatements, reconciliationOverview } from '@rental/property/server';
import { Card, CardHeader, EmptyState, PageTitle, Pill } from '@/components/kit/core';
import { approveReconciliationAction, importStatementAction, issueStatementsAction, matchAction, minimumFeesAction, prepareReconciliationAction } from '@/server/actions/property';
import { importFeedStatementAction } from '@/server/actions/bank-feed';
import { decideReopenAction, requestReopenAction } from '@/server/actions/operations';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Panel } from '../panel';
import { Step, Steps } from '../steps';
import { Page, Table, Text, today, usd } from '../ui';

export const metadata = { title: 'Month end' };

const lastMonth = (day: string) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);

export default async function MonthEndPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [{ months, openBank, openCash }, statements, reopens] = await Promise.all([reconciliationOverview(db, ctx.tenant.id), listOwnerStatements(db, ctx.tenant.id), listMonthReopens(db, ctx.tenant.id)]);
  const pendingReopen = new Set(reopens.filter((r) => r.status === 'requested').map((r) => r.reconciliationId));
  const money = ctx.can('property.money');
  const approver = ctx.can('property.approve');
  const last = lastMonth(today(ctx.tenant.timezone));
  const latest = months[0];
  // The bank feed's lines for last month, when a connected account is the trust account.
  const feed = money ? await feedStatementLines(db, ctx.tenant.id, last) : null;

  return (
    <Page>
      <PageTitle title="Month end" sub="Once a month ends, check the trust account against your bank. Owners cannot be paid until last month is closed." />

      <Steps>
        <Step n={1} title="Charge minimum fees" text="Tops up your fee where rent was collected but the percentage came to less than the agreed minimum. Safe to run again.">
          {money && (
            <Panel label="Minimum fees" title="Charge minimum fees" sub="For a month that has ended." action={minimumFeesAction.bind(null, slug)} submit="Charge minimum fees" testId="minimum-form" variant="secondary" plus={false}>
              <Text label="Month" name="period" id="feePeriod" type="month" defaultValue={last} />
            </Panel>
          )}
        </Step>
        <Step n={2} title="Import the trust bank statement" text="Copy the lines from your bank statement. Most match by themselves." done={latest?.period === last}>
          {money && feed && (
            <Panel label="Import from bank feed" title="Import last month from the bank feed" sub={`The bank feed has ${feed.lines} posted line(s) for ${last}${feed.pending ? ` (${feed.pending} still pending at the bank, left out)` : ''}, adding up to ${usd(feed.total)}. Enter the opening and closing balances from your statement: they must agree with the lines.`} action={importFeedStatementAction.bind(null, slug)} submit="Import from feed" testId="feed-statement-form" plus={false}>
              <Text label="Month" name="period" id="feedPeriod" type="month" defaultValue={last} />
              <div className="grid grid-cols-2 gap-3">
                <Text label="Opening balance $" name="opening" id="feedOpening" inputMode="decimal" />
                <Text label="Closing balance $" name="closing" id="feedClosing" inputMode="decimal" />
              </div>
            </Panel>
          )}
          {money && (
            <Panel label={feed ? 'Paste a statement instead' : 'Import bank statement'} title="Import the bank statement" sub="One line each: date,amount,description. Money in positive, money out negative. No $ or commas in amounts." action={importStatementAction.bind(null, slug)} submit="Import" testId="statement-form" variant={feed ? 'secondary' : 'primary'} plus={false}>
              <Text label="Month" name="period" type="month" defaultValue={last} />
              <div className="grid grid-cols-2 gap-3">
                <Text label="Opening balance $" name="opening" inputMode="decimal" />
                <Text label="Closing balance $" name="closing" inputMode="decimal" />
              </div>
              <label className="flex flex-col gap-1.5 text-[13px] font-semibold">Statement lines
                <textarea name="csv" rows={8} className="mono rounded-lg border border-control bg-surface p-2 text-sm font-normal" placeholder={`${last}-03,1800.00,Deposit\n${last}-10,-1156.00,Owner payout`} />
              </label>
            </Panel>
          )}
        </Step>
        <Step n={3} title="Match anything left over" text={openBank.length ? `${openBank.length} bank line(s) still need matching below.` : 'Nothing left to match.'} done={openBank.length === 0} />
        <Step n={4} title="Prepare, then a second person approves" text="The bank, your books and what you owe clients must agree to the cent. Approving closes the month." done={latest?.status === 'approved'} />
        <Step n={5} title="Send owner statements" text="One statement per owner. Statements never change once issued." />
      </Steps>

      {openBank.length > 0 && (
        <Card className="p-5" data-testid="unmatched">
          <CardHeader title="Bank lines to match" sub="Tick the entries that make up each bank line. One bank payment may cover several." />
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

      {reopens.length > 0 && (
        <Card className="p-5" data-testid="reopens">
          <CardHeader title="Requests to reopen a closed month" />
          <ul className="mt-3 flex flex-col divide-y divide-subtle text-sm">
            {reopens.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span><span className="mono">{r.period}</span> · {r.reason} <span className="text-xs text-fg-3">· asked by {r.requestedByName} {r.requestedAt}</span></span>
                <span className="flex items-center gap-2">
                  <Pill tone={r.status === 'requested' ? 'warning' : r.status === 'approved' ? 'success' : 'neutral'}>{r.status === 'requested' ? 'Waiting' : r.status === 'approved' ? `Reopened ${r.approvedAt ?? ''}` : 'Refused'}</Pill>
                  {r.status === 'requested' && r.requestedBy === ctx.user.id && <span className="text-xs text-fg-2">Needs someone other than {r.requestedByName}</span>}
                  {r.status === 'requested' && approver && r.requestedBy !== ctx.user.id && (
                    <>
                      <ActionForm action={decideReopenAction.bind(null, slug)} submit="Reopen" hidden={{ id: r.id, decision: 'approve' }} confirm={`Reopen ${r.period}? It must be prepared and approved again.`} />
                      <ActionForm action={decideReopenAction.bind(null, slug)} submit="Refuse" variant="secondary" hidden={{ id: r.id, decision: 'refuse' }} />
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="p-0">
        <div className="p-5 pb-2"><CardHeader title="Months" /></div>
        {months.length === 0 ? <EmptyState title="No months yet" sub="Import a bank statement to start." /> : (
          <Table head={['Month', 'Bank', 'Your books', 'Owed to clients', 'Status', '']}>
            {months.map((m) => (
              <tr key={m.statementId}>
                <td className="mono">{m.period}</td>
                <td className="mono">{m.adjusted ? usd(m.adjusted) : '-'}</td>
                <td className="mono">{m.cash ? usd(m.cash) : '-'}</td>
                <td className="mono">{m.clients ? usd(m.clients) : '-'}</td>
                <td>
                  <Pill tone={m.status === 'approved' ? 'success' : 'warning'}>{m.status === 'approved' ? 'Closed' : m.id ? 'Waiting for approval' : 'Imported'}</Pill>
                  {m.status === 'prepared' && (m.unmatched! > 0 || m.adjusted !== m.cash || m.assets !== m.clients) && (
                    <span className="block text-xs text-danger">Does not agree{m.unmatched ? `: ${m.unmatched} bank line(s) unmatched` : ''}</span>
                  )}
                </td>
                <td>
                  <div className="flex flex-wrap justify-end gap-2">
                    {m.status !== 'approved' && money && <ActionForm action={prepareReconciliationAction.bind(null, slug)} submit="Prepare" variant="secondary" hidden={{ statementId: m.statementId }} />}
                    {m.status === 'prepared' && approver && m.preparedBy !== ctx.user.id && (
                      <ActionForm action={approveReconciliationAction.bind(null, slug)} submit="Approve month" hidden={{ id: m.id! }} confirm={`Approve ${m.period}? The month is then closed for good.`} />
                    )}
                    {m.status === 'prepared' && m.preparedBy === ctx.user.id && <span className="text-xs text-fg-2">A second person approves</span>}
                    {m.status === 'approved' && money && m.id && !pendingReopen.has(m.id) && (
                      <Panel label="Reopen" title={`Reopen ${m.period}`} sub="Only for a real mistake. A second person approves; a later closed month must be reopened first. Statements already sent stay; the correction shows on the next one." action={requestReopenAction.bind(null, slug)} submit="Ask to reopen" hidden={{ id: m.id }} variant="secondary" plus={false} testId="request-reopen">
                        <Text label="What is wrong" name="reason" />
                      </Panel>
                    )}
                    {m.status === 'approved' && money && <ActionForm action={issueStatementsAction.bind(null, slug)} submit="Issue owner statements" variant="secondary" hidden={{ period: m.period }} />}
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-0">
        <div className="p-5 pb-2"><CardHeader title="Owner statements" /></div>
        {statements.length === 0 ? <EmptyState title="No statements yet" sub="They appear after a month is closed." /> : (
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
