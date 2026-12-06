import { leaseChoices, listMoveOuts } from '@rental/property/server';
import { Card, EmptyState, Notice, PageTitle, Pill } from '@/components/kit/core';
import { approveDepositAction, moveOutAction, prepareDepositAction, refundSentAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Panel } from '../panel';
import { Choose, Page, Text, today, usd } from '../ui';

export const metadata = { title: 'Move-out' };

export default async function MoveOutPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [leases, moves] = await Promise.all([leaseChoices(db, ctx.tenant.id), listMoveOuts(db, ctx.tenant.id)]);
  const money = ctx.can('property.money');

  const record = ctx.can('property.manage') && leases.length > 0 && (
    <Panel label="Record a move-out" title="Record a move-out" sub="This ends the lease and starts the deposit refund deadline. It cannot be undone." action={moveOutAction.bind(null, slug)} submit="Record move-out" testId="moveout-form">
      <Choose label="Tenant" name="leaseId">{leases.map((l) => <option key={l.id} value={l.id}>{l.tenant} · {l.property}</option>)}</Choose>
      <Text label="Moved out on" name="surrenderedOn" type="date" defaultValue={today(ctx.tenant.timezone)} />
      <Text label="Forwarding address" name="forwardingAddress" required={false} hint="Where the refund and itemisation go" />
    </Panel>
  );

  return (
    <Page>
      <PageTitle title="Move-out and deposits" sub="End a lease, list any deductions, have a second person approve, then send the refund." actions={record} />
      <Notice kind="warning">The refund deadline and what may be deducted are legal rules: confirm them with counsel. Ordinary wear is not a deduction. Keep your photos and invoices.</Notice>

      {moves.length === 0 ? <Card className="p-0"><EmptyState title="No move-outs yet" /></Card> : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {moves.map((m) => (
            <Card key={m.id} className="flex flex-col gap-3 p-5" data-testid="moveout">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-base font-bold">{m.tenant}</p>
                  <p className="text-sm text-fg-3">{m.property} · moved out {m.surrenderedOn}</p>
                </div>
                <Pill tone={m.sent ? 'success' : m.overdue ? 'danger' : 'warning'}>{m.sent ? 'Refund sent' : m.overdue ? 'Past deadline' : m.status === 'approved' ? 'Approved, not sent' : m.status === 'prepared' ? 'Waiting for approval' : 'To prepare'}</Pill>
              </div>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div><dt className="text-fg-3">Refund due by</dt><dd className={m.overdue ? 'font-semibold text-danger' : 'font-medium'}>{m.dueOn}</dd></div>
                <div><dt className="text-fg-3">Send to</dt><dd className="font-medium">{m.address ?? 'No forwarding address'}</dd></div>
              </dl>
              {m.status === 'open' ? (
                <p className="text-sm">Deposit held: <strong className="mono">{usd(m.heldNow)}</strong></p>
              ) : (
                <div className="rounded-lg bg-sunken p-3 text-sm">
                  {m.lines.length === 0 && <p>No deductions.</p>}
                  {m.lines.map((l, i) => <p key={i} className="flex justify-between gap-3"><span>{l.description}</span><span className="mono">{usd(l.amountMinor)}</span></p>)}
                  <p className="mt-2 border-t border-subtle pt-2 font-semibold">Held {usd(m.held)} · kept {usd(m.applied)} · refund {usd(m.refund)}</p>
                  {Number(m.balanceDue) > 0 && <p className="text-danger">The tenant still owes {usd(m.balanceDue)}.</p>}
                </div>
              )}
              <div className="flex flex-wrap gap-2 border-t border-subtle pt-3">
                {m.status !== 'approved' && money && (
                  <Panel label={m.status === 'open' ? 'Prepare refund' : 'Change deductions'} title="Deductions from the deposit" sub={`Deposit held: ${usd(m.heldNow)}. Leave empty to refund everything.`} action={prepareDepositAction.bind(null, slug)} submit="Prepare" hidden={{ id: m.id }} variant="secondary" plus={false}>
                    <label className="flex flex-col gap-1.5 text-[13px] font-semibold">One per line: amount, what for
                      <textarea name="deductions" rows={5} className="rounded-lg border border-control bg-surface p-2 text-sm font-normal" placeholder={'300.00, Broken window\n80.00, Carpet cleaning'} />
                    </label>
                  </Panel>
                )}
                {m.status === 'prepared' && ctx.can('property.approve') && m.preparedBy !== ctx.user.id && (
                  <ActionForm action={approveDepositAction.bind(null, slug)} submit="Approve" hidden={{ id: m.id }} confirm="Approve this itemisation? It cannot be changed afterwards." />
                )}
                {m.status === 'prepared' && m.preparedBy === ctx.user.id && <p className="self-center text-xs text-fg-2">A second person approves.</p>}
                {m.status === 'approved' && !m.sent && money && <ActionForm action={refundSentAction.bind(null, slug)} submit="Mark refund sent" variant="secondary" hidden={{ id: m.id }} />}
              </div>
            </Card>
          ))}
        </div>
      )}
    </Page>
  );
}
