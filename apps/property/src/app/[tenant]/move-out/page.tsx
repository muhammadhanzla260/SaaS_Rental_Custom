import { DEDUCTION_CATEGORIES, DEDUCTION_LABELS, leaseChoices, leaseDocumentChoices, listMoveOuts } from '@rental/property/server';
import Link from 'next/link';
import { Card, EmptyState, Notice, PageTitle, Pill } from '@rental/ui';
import { CameBack } from '../came-back';
import { approveDepositAction, moveOutAction, refundSentAction } from '@/server/actions/property';
import { keysPossessionAction, prepareDeductionsAction } from '@/server/actions/operations';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Panel } from '../panel';
import { Choose, dollars, Page, Text, today, usd } from '../ui';

export const metadata = { title: 'Move-out' };

export default async function MoveOutPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [leases, moves] = await Promise.all([leaseChoices(db, ctx.tenant.id), listMoveOuts(db, ctx.tenant.id)]);
  const money = ctx.can('property.money');
  // Refunds, undo, bounced and came-back are for admins only (the owner's rule, 19 Dec 2026).
  const approve = ctx.can('property.approve');
  const manage = ctx.can('property.manage');
  const docsByLease = await leaseDocumentChoices(db, ctx.tenant.id, moves.filter((m) => m.status !== 'approved').map((m) => m.leaseId));
  const sel = 'h-9 rounded-md border border-line bg-surface px-2 text-sm';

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
              <p className="flex flex-wrap gap-3 text-xs">
                <span>{m.possession ? `Keys back (${m.keysReturned ?? 0}) ${m.keysReturnedOn ?? ''} · possession ${m.possession}` : 'Keys and possession not recorded yet'}</span>
                <Link href={`/${slug}/inspections/compare/${m.leaseId}`} className="text-accent-text hover:underline">Move-in vs move-out</Link>
                {m.turnoverId && <Link href={`/${slug}/onboarding/${m.turnoverId}`} className="text-accent-text hover:underline">Turnover checklist</Link>}
              </p>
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
                {manage && !m.possession && (
                  <Panel label="Keys and possession" title="Keys back and home handed over" sub="Needed before the refund can be approved." action={keysPossessionAction.bind(null, slug)} submit="Save" hidden={{ id: m.id }} variant="secondary" plus={false} testId="keys-possession">
                    <Text label="Keys and remotes returned" name="keys" inputMode="numeric" defaultValue="0" />
                    <Text label="Returned on" name="returnedOn" type="date" defaultValue={today(ctx.tenant.timezone)} />
                    <Text label="Note" name="note" required={false} />
                  </Panel>
                )}
                {m.status !== 'approved' && money && (
                  <Panel label={m.status === 'open' ? 'Prepare refund' : 'Change deductions'} title="Deductions from the deposit" sub={`Deposit held: ${usd(m.heldNow)}. Leave all rows empty to refund everything. Damage and cleaning must be beyond normal wear. Every deduction except unpaid rent needs a photo or invoice on the lease (upload it on the lease page first).`} action={prepareDeductionsAction.bind(null, slug)} submit="Prepare" hidden={{ id: m.id }} variant="secondary" plus={false} testId="deductions-form">
                    {Array.from({ length: Math.max(6, m.lines.length + 1) }, (_, i) => { const cur = m.lines[i]; return (
                      <fieldset key={i} className="flex flex-col gap-2 rounded-md border border-subtle p-2 text-sm">
                        <legend className="px-1 text-xs text-fg-3">Deduction {i + 1}</legend>
                        <div className="flex flex-wrap gap-2">
                          <input name={`desc_${i}`} defaultValue={cur?.description} placeholder="What for" aria-label={`Deduction ${i + 1} description`} className={`${sel} flex-1`} />
                          <input name={`amount_${i}`} defaultValue={cur ? dollars(cur.amountMinor) : undefined} placeholder="$" inputMode="decimal" aria-label={`Deduction ${i + 1} amount`} className={`${sel} w-24`} />
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <select name={`cat_${i}`} defaultValue={cur?.category ?? 'damage'} aria-label={`Deduction ${i + 1} kind`} className={sel}>{DEDUCTION_CATEGORIES.map((c) => <option key={c} value={c}>{DEDUCTION_LABELS[c]}</option>)}</select>
                          <input name={`area_${i}`} defaultValue={cur?.area ?? undefined} placeholder="Area (e.g. Kitchen)" aria-label={`Deduction ${i + 1} area`} className={`${sel} w-40`} />
                          <select name={`doc_${i}`} defaultValue={cur?.documentId ?? ''} aria-label={`Deduction ${i + 1} evidence`} className={`${sel} max-w-48`}><option value="">No evidence</option>{(docsByLease.get(m.leaseId) ?? []).map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</select>
                          <label className="flex items-center gap-1 text-xs"><input type="checkbox" name={`wear_${i}`} defaultChecked={!!cur?.beyondWear} /> Beyond normal wear</label>
                        </div>
                      </fieldset>
                    ); })}
                  </Panel>
                )}
                {m.status === 'prepared' && ctx.can('property.approve') && m.preparedBy !== ctx.user.id && m.possession && (
                  <ActionForm action={approveDepositAction.bind(null, slug)} submit="Approve" hidden={{ id: m.id }} confirm="Approve this itemisation? It cannot be changed afterwards." />
                )}
                {m.status === 'prepared' && m.preparedBy === ctx.user.id && <p className="self-center text-xs text-fg-2">A second person approves.</p>}
                {m.cameBack && <p className="w-full text-sm font-semibold text-danger">The refund came back ({m.cameBack}). Check the address, then {m.cameBackBy === ctx.user.id ? 'someone else sends it again' : 'send it again'}.</p>}
                {m.status === 'approved' && m.sent && Number(m.refund) > 0 && approve && <CameBack slug={slug} kind="deposit" id={m.id} to={m.tenant} amount={usd(m.refund)} />}
                {m.status === 'approved' && !m.sent && money && m.cameBackBy !== ctx.user.id && <ActionForm action={refundSentAction.bind(null, slug)} submit={m.cameBack ? 'Mark refund sent again' : 'Mark refund sent'} variant="secondary" hidden={{ id: m.id }} />}
              </div>
            </Card>
          ))}
        </div>
      )}
    </Page>
  );
}
