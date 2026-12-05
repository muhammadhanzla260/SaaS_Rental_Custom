import { listLeases, listMoveOuts } from '@rental/property/server';
import { Card, CardHeader, EmptyState, Notice, PageTitle, Pill } from '@/components/kit/core';
import { approveDepositAction, moveOutAction, prepareDepositAction, refundSentAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Choose, formRow, Page, Text, today, usd } from '../ui';

export const metadata = { title: 'Move-out' };

export default async function MoveOutPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [leases, moves] = await Promise.all([listLeases(db, ctx.tenant.id), listMoveOuts(db, ctx.tenant.id)]);
  const money = ctx.can('property.money');

  return (
    <Page>
      <PageTitle title="Move-out and deposits" sub="End a lease, list any deductions, have a second person approve, then send the refund and the itemisation." />
      <Notice kind="warning">The 30-day deadline and what may be deducted are legal rules. Confirm them with counsel; ordinary wear is not a deduction. Keep your photos and invoices.</Notice>

      {ctx.can('property.manage') && leases.length > 0 && (
        <Card className="p-4">
          <CardHeader title="Record a move-out" sub="This ends the lease and starts the refund deadline." />
          <ActionForm action={moveOutAction.bind(null, slug)} submit="Record move-out" confirm="End this lease? This cannot be undone." className={`mt-3 ${formRow}`} testId="moveout-form">
            <Choose label="Lease" name="leaseId">{leases.map((l) => <option key={l.id} value={l.id}>{l.number} - {l.tenant}</option>)}</Choose>
            <Text label="Moved out on" name="surrenderedOn" type="date" defaultValue={today(ctx.tenant.timezone)} />
            <Text label="Forwarding address" name="forwardingAddress" required={false} hint="Where the refund goes" />
          </ActionForm>
        </Card>
      )}

      {moves.length === 0 && <Card className="p-0"><EmptyState title="No move-outs yet" /></Card>}
      {moves.map((m) => (
        <Card key={m.id} className="p-4" data-testid="moveout">
          <CardHeader
            title={`${m.tenant} · ${m.property}`}
            sub={`${m.lease} · moved out ${m.surrenderedOn} · refund due by ${m.dueOn}${m.address ? ` · ${m.address}` : ' · no forwarding address'}`}
            actions={<Pill tone={m.sent ? 'success' : m.overdue ? 'danger' : 'warning'}>{m.sent ? 'Refund sent' : m.overdue ? 'Overdue' : m.status === 'approved' ? 'Approved, not sent' : m.status === 'prepared' ? 'Waiting for approval' : 'To prepare'}</Pill>}
          />
          {m.status === 'open' ? (
            <p className="mt-2 text-sm">Deposit held: <strong className="mono">{usd(m.heldNow)}</strong></p>
          ) : (
            <div className="mt-2 text-sm">
              {m.lines.map((l, i) => <p key={i}>{l.description}: <span className="mono">{usd(l.amountMinor)}</span></p>)}
              <p className="mt-1 font-semibold">Held {usd(m.held)} · kept {usd(m.applied)} · refund {usd(m.refund)}{Number(m.balanceDue) > 0 ? ` · tenant still owes ${usd(m.balanceDue)}` : ''}</p>
            </div>
          )}
          <div className="mt-3 flex flex-col gap-3">
            {m.status !== 'approved' && money && (
              <ActionForm action={prepareDepositAction.bind(null, slug)} submit={m.status === 'open' ? 'Prepare' : 'Prepare again'} variant="secondary" hidden={{ id: m.id }} className="flex flex-col items-start gap-2">
                <label className="flex w-full max-w-md flex-col gap-1.5 text-[13px] font-semibold">Deductions, one per line: amount, what for
                  <textarea name="deductions" rows={3} className="rounded-lg border border-control bg-surface p-2 text-sm font-normal" placeholder="300.00, Broken window" />
                </label>
              </ActionForm>
            )}
            {m.status === 'prepared' && ctx.can('property.approve') && m.preparedBy !== ctx.user.id && (
              <ActionForm action={approveDepositAction.bind(null, slug)} submit="Approve" hidden={{ id: m.id }} confirm="Approve this itemisation? It cannot be changed afterwards." />
            )}
            {m.status === 'prepared' && m.preparedBy === ctx.user.id && <p className="text-xs text-fg-2">A second person approves.</p>}
            {m.status === 'approved' && !m.sent && money && <ActionForm action={refundSentAction.bind(null, slug)} submit="Mark refund and itemisation sent" variant="secondary" hidden={{ id: m.id }} />}
          </div>
        </Card>
      ))}
    </Page>
  );
}
