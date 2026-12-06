import Link from 'next/link';
import { depositCheck, type DepositState } from '@rental/property/server';
import { Card, CardHeader, EmptyState, Notice, PageTitle, Pill } from '@/components/kit/core';
import { depositExceptionAction, recordDepositAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../../action-form';
import { Panel } from '../../panel';
import { Page, Table, Text, today, usd } from '../../ui';

export const metadata = { title: 'Deposit check' };

const STATE: Record<DepositState, ['success' | 'warning' | 'danger' | 'neutral' | 'info', string]> = {
  waiting: ['warning', 'To deposit'], overdue: ['danger', 'Overdue'], on_time: ['success', 'On time'], late: ['danger', 'Deposited late'], exception: ['info', 'Written exception'],
};
const METHOD: Record<string, string> = { ach: 'Online', card: 'Card', check: 'Check', money_order: 'Money order', cashiers_check: "Cashier's check", transfer_in: 'Bank transfer' };

export default async function DepositsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const c = await depositCheck(db, ctx.tenant.id);
  const money = ctx.can('property.money');
  const approve = ctx.can('property.approve');
  const toDeposit = c.rows.filter((r) => r.state === 'waiting' || r.state === 'overdue');

  return (
    <Page>
      <PageTitle title="Deposit check" sub={`Each payment must be in the trust account by the close of the ${c.days === 2 ? 'second' : `${c.days}th`} working day after it was received (TREC §535.146), unless agreed otherwise in writing. Weekends and bank holidays do not count.`} />
      <p className="text-sm"><Link href={`/${slug}/property/rent`} className="text-accent-text hover:underline">← Back to Rent</Link></p>

      {c.overdue > 0 ? <Notice kind="danger">{c.overdue} payment{c.overdue === 1 ? ' is' : 's are'} past the deposit deadline. Deposit {c.overdue === 1 ? 'it' : 'them'} today and record the date below.</Notice>
        : <Notice kind="success">No payment is past its deposit deadline.</Notice>}

      <Card className="p-5" data-testid="to-deposit">
        <CardHeader title="Record a bank deposit" sub="Tick the checks and money orders that went into the trust account together, and the date of the deposit slip. Online payments and bank transfers are deposited by themselves." />
        {toDeposit.length === 0 ? <p className="mt-3 text-sm text-fg-3">Nothing waiting to be deposited.</p> : money ? (
          <ActionForm action={recordDepositAction.bind(null, slug)} submit="Record deposit" testId="deposit-form" className="mt-3 flex flex-col gap-3 [&>button]:self-start">
            <div className="flex flex-col gap-2">
              {toDeposit.map((r) => (
                <label key={r.id} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="receipt" value={r.id} defaultChecked className="mt-1" />
                  <span>{usd(r.amount)} {METHOD[r.method] ?? r.method} from {r.tenant} ({r.property}), received {r.receivedOn}, deposit by {r.deadline} <Pill tone={STATE[r.state][0]}>{STATE[r.state][1]}</Pill></span>
                </label>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Text label="Deposit date" name="depositedOn" type="date" defaultValue={today(ctx.tenant.timezone)} />
              <Text label="Deposit slip or note" name="note" required={false} />
            </div>
          </ActionForm>
        ) : <p className="mt-3 text-sm text-fg-3">{toDeposit.length} waiting. Someone who records rent can mark the deposit.</p>}
      </Card>

      <Card className="p-0" data-testid="deposit-check">
        <div className="p-5 pb-2"><CardHeader title="Payments of the last 60 days" sub={`${c.late} deposited late · ${c.waiting} still to deposit · ${c.overdue} overdue`} /></div>
        {c.rows.length === 0 ? <EmptyState title="No payments yet" /> : (
          <Table head={['Received', 'From', 'Amount', 'Deposit by', 'Deposited', 'Status', '']}>
            {c.rows.map((r) => (
              <tr key={r.id} data-testid="deposit-row">
                <td>{r.receivedOn}<span className="block text-xs text-fg-3">{METHOD[r.method] ?? r.method}</span></td>
                <td>{r.tenant}<span className="block text-xs text-fg-3">{r.property} · {r.lease}</span></td>
                <td className="mono">{usd(r.amount)}</td>
                <td>{r.deadline}</td>
                <td>{r.depositedOn ?? '–'}{(r.note || r.exception) && <span className="block max-w-[260px] text-xs text-fg-3">{r.exception ?? r.note}</span>}</td>
                <td><Pill tone={STATE[r.state][0]}>{STATE[r.state][1]}</Pill></td>
                <td>{approve && !r.exception && r.state !== 'on_time' && (
                  <Panel label="Written exception" title="Other deposit timing agreed in writing" sub="Only when the parties expressly agreed in writing to different timing. Say where the agreement is kept." action={depositExceptionAction.bind(null, slug)} submit="Record exception" hidden={{ id: r.id }} variant="secondary" plus={false}>
                    <Text label="What was agreed, and where it is kept" name="exception" />
                  </Panel>
                )}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </Page>
  );
}
