import Link from 'next/link';
import { notFound } from 'next/navigation';
import { OrgError } from '@rental/platform';
import { applicationDetail } from '@rental/property/server';
import { Card, CardHeader, Notice, PageTitle, Pill } from '@rental/ui';
import {
  applicationFeeAction, decideApplicationAction, leaseFromApplicationAction, recordScreeningAction, runScreeningAction, withdrawApplicationAction,
} from '@/server/actions/property';
import { feeRefundedAction } from '@/server/actions/operations';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../../../action-form';
import { Panel } from '../../../panel';
import { Choose, Page, Text, today, usd, dollars } from '../../../ui';
import { FilePick } from '../../../file-pick';
import { FormsSection } from '../../../forms-section';

export const metadata = { title: 'Application' };

const STATUS: Record<string, ['info' | 'warning' | 'success' | 'danger' | 'neutral', string]> = {
  submitted: ['info', 'New'], screening: ['warning', 'Screening'], approved: ['success', 'Approved'], denied: ['danger', 'Declined'], withdrawn: ['neutral', 'Withdrawn'], leased: ['success', 'Leased'],
};
const REC: Record<string, ['success' | 'warning' | 'danger', string]> = { accept: ['success', 'Recommended'], conditional: ['warning', 'Recommended with conditions'], decline: ['danger', 'Not recommended'] };

export default async function ApplicationPage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const ctx = await pageContext(slug, 'property.view');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const a = await applicationDetail(db, ctx.tenant.id, id).catch((e) => { if (e instanceof OrgError) notFound(); throw e; });
  const manage = ctx.can('property.manage');
  const d = a.details as { currentAddress?: string; employer?: string | null; occupants?: number; pets?: string | null; message?: string | null };
  const r = a.screening_result as { recommendation?: string; creditScore?: number | null; evictions?: number; criminal?: string; notes?: string } | null;
  const open = ['submitted', 'screening'].includes(a.status);
  const income = a.income ? Number(a.income) : null;
  const ratio = income ? income / Number(a.rent) : null;
  const need = a.incomeMultipleBp / 10_000;
  const feeBlocks = !a.finished || (a.feeBeforeScreening && a.fee_status === 'due');
  const id1 = { id: a.id };

  return (
    <Page>
      <p className="text-sm"><Link href={`/${slug}/leasing`} className="text-accent-text hover:underline">← Back to Leasing</Link></p>
      <PageTitle title={`${a.name} · ${a.number}`} sub={`${a.headline} · ${a.property} · sent ${a.submitted}`}
        actions={!a.finished && a.status === 'submitted' ? <Pill tone="warning">Not finished</Pill> : <Pill tone={STATUS[a.status]![0]}>{STATUS[a.status]![1]}</Pill>} />
      {!a.finished && a.status === 'submitted' && <Notice kind="warning">Not finished: the applicant filled in the form but has not paid the fee, so there is nothing to review yet. They can pay from the link in their email. If they paid you another way, press Mark paid below.</Notice>}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5" data-testid="application-details">
          <CardHeader title="Applicant" />
          <dl className="mt-3 grid gap-2 text-sm">
            <div><dt className="text-fg-3">Contact</dt><dd>{[a.email, a.phone].filter(Boolean).join(' · ')}</dd></div>
            <div><dt className="text-fg-3">Lives at</dt><dd>{d.currentAddress}</dd></div>
            <div><dt className="text-fg-3">Income</dt><dd>{income ? <>{usd(income)} a month · {ratio!.toFixed(1)}× rent {need > 0 && (ratio! >= need ? <Pill tone="success">Meets {need}×</Pill> : <Pill tone="warning">Below {need}×</Pill>)}</> : 'Not given'}</dd></div>
            {d.employer && <div><dt className="text-fg-3">Employer</dt><dd>{d.employer}</dd></div>}
            <div><dt className="text-fg-3">People</dt><dd>{d.occupants ?? 1}</dd></div>
            {d.pets && <div><dt className="text-fg-3">Pets</dt><dd>{d.pets}</dd></div>}
            {a.move_in_on && <div><dt className="text-fg-3">Wants to move in</dt><dd>{a.move_in_on}</dd></div>}
            {d.message && <div><dt className="text-fg-3">Message</dt><dd className="whitespace-pre-line">{d.message}</dd></div>}
          </dl>
        </Card>

        <Card className="p-5" data-testid="application-record">
          <CardHeader title="What they agreed to" sub="Kept as a record." />
          <ul className="mt-3 flex flex-col gap-1 text-sm">
            {a.disclosures.map((x) => <li key={x.title}>✓ {x.title} <span className="text-xs text-fg-3">v{x.version} · {new Date(x.at).toLocaleString('en-US', { timeZone: ctx.tenant.timezone, year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}</span></li>)}
            {a.consent_at ? <li>✓ Screening consent <span className="text-xs text-fg-3">{a.consent_at}</span></li> : <li className="text-fg-3">No screening consent</li>}
          </ul>
          {a.ip && <p className="mt-2 text-xs text-fg-3">From internet address {a.ip}</p>}
        </Card>
      </div>

      {(['submitted', 'screening'].includes(a.status) && a.decision_due) && (
        <Notice kind={a.decision_late ? 'warning' : 'info'}>{a.decision_late ? `The decision is late: it was due ${a.decision_due}.` : `Decide by ${a.decision_due}.`} Next: {a.fee_status === 'due' && Number(a.fee) > 0 ? 'get the fee paid (or mark it paid or waived), then enter the screening result, then decide.' : 'enter the screening result, then approve or decline.'}</Notice>
      )}
      <Card className="p-5" data-testid="application-fee">
        <CardHeader title="Application fee" sub={Number(a.fee) > 0 ? usd(Number(a.fee)) : 'No fee for this listing'} />
        {a.refund_due && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm" data-testid="fee-refund">
            {a.refunded_at ? <span>Fee refunded {a.refunded_at}{a.refund_note ? `: ${a.refund_note}` : ''}</span> : <>
              <span className={a.refund_late ? 'font-semibold text-danger' : ''}>Refund the {usd(Number(a.fee))} fee by {a.refund_due}.</span>
              {ctx.can('property.money') && (
                <Panel label="Record refund" title="Fee refunded" sub="How and when the application fee went back." action={feeRefundedAction.bind(null, slug)} submit="Save" hidden={{ id: a.id }} variant="secondary" plus={false}>
                  <Text label="How" name="note" placeholder="Zelle on 12 Dec, ref 4471" />
                </Panel>
              )}
            </>}
          </div>
        )}
        {Number(a.fee) > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Pill tone={a.fee_status === 'due' ? 'warning' : a.refunded_at ? 'neutral' : 'success'}>{a.fee_status === 'due' ? (a.fee_payment === 'pending' ? 'Paid online, on its way' : 'Not paid') : a.refunded_at ? 'Paid, then refunded' : a.fee_status === 'paid' ? 'Paid' : 'Waived'}</Pill>
            {a.fee_status === 'due' && open && (a.fee_payment === 'pending' ? <span className="text-sm text-fg-3">It marks itself paid when the bank confirms the money.</span>
              : a.fee_payment === 'returned' ? <span className="text-sm text-danger">The bank took the payment back. The applicant can pay again from their link.</span>
              : a.feeOnline ? <span className="text-sm text-fg-3">They can pay online from the link in their email; it then marks itself paid.</span> : null)}
            {manage && open && a.fee_status !== 'due' && a.fee_payment !== 'settled' && !a.refunded_at && <ActionForm action={applicationFeeAction.bind(null, slug)} submit="Undo" variant="ghost" hidden={{ ...id1, status: 'due' }} testId="fee-undo" confirm="Undo this? The fee will show as not paid again." />}
            {a.fee_status === 'paid' && a.fee_payment === 'settled' && <span className="text-sm text-fg-3">Paid online</span>}
            {manage && a.fee_status === 'due' && a.fee_payment !== 'pending' && open && (
              <>
                <ActionForm action={applicationFeeAction.bind(null, slug)} submit="Mark paid" hidden={{ ...id1, status: 'paid' }} testId="fee-paid" />
                <ActionForm action={applicationFeeAction.bind(null, slug)} submit="Waive" variant="ghost" hidden={{ ...id1, status: 'waived' }} testId="fee-waive" />
              </>
            )}
          </div>
        )}
      </Card>

      <Card className="p-5" data-testid="application-screening">
        <CardHeader title="Screening" sub="Credit, eviction and criminal checks. Run one here, or order it on the screening company's own site and enter the result." />
        {r ? (
          <div className="mt-3 flex flex-col gap-2 text-sm">
            <div><Pill tone={REC[r.recommendation ?? 'conditional']![0]}>{REC[r.recommendation ?? 'conditional']![1]}</Pill> <span className="text-xs text-fg-3">by {a.screening_provider === 'test' ? 'Test Screening Co (no real check)' : a.screening_provider?.replace(/^outside:/, '')}</span></div>
            {a.screening_ref && a.screening_provider?.startsWith('outside:') && <Link href={`/${slug}/documents/${a.screening_ref}`} className="text-accent-text hover:underline" data-testid="screening-report">Open the screening report</Link>}
            <p>Credit score {r.creditScore ?? '–'} · evictions {r.evictions ?? 0} · criminal: {r.criminal}</p>
            {r.notes && <p className="text-fg-3">{r.notes}</p>}
          </div>
        ) : !a.consent_at ? <p className="mt-3 text-sm text-fg-3">The applicant did not consent to screening.</p> : (
          <div className="mt-3 flex flex-col gap-2">
            {feeBlocks && <Notice kind="info">Screening waits until the fee is paid or waived. You can change this in Settings.</Notice>}
            {manage && open && !feeBlocks && (
              <div className="flex flex-wrap gap-2">
                <ActionForm action={runScreeningAction.bind(null, slug)} submit="Run screening" hidden={id1} testId="run-screening" />
                <Panel label="Enter a result from outside" title="Enter a screening result" sub="For a report you ordered on the screening company's own site. The company details go in the decline notice if you decline." action={recordScreeningAction.bind(null, slug)} submit="Save result" hidden={id1} testId="record-screening" variant="secondary" plus={false}>
                  <Text label="Screening company" name="company" required />
                  <Text label="Company address" name="address" required />
                  <Text label="Company phone" name="phone" type="tel" required />
                  <Choose label="Their recommendation" name="recommendation" defaultValue="accept">
                    <option value="accept">Recommended</option>
                    <option value="conditional">Recommended with conditions</option>
                    <option value="decline">Not recommended</option>
                  </Choose>
                  <Text label="Credit score" name="creditScore" inputMode="numeric" required={false} hint="Leave empty if the report has none." />
                  <Text label="Evictions" name="evictions" inputMode="numeric" defaultValue="0" />
                  <Text label="Criminal records" name="criminal" required={false} placeholder="none reported" />
                  <Text label="Notes" name="notes" required={false} />
                  <FilePick name="report" label="The report (PDF, optional)" button="Attach the report" accept="application/pdf" />
                </Panel>
              </div>
            )}
          </div>
        )}
      </Card>

      <Card className="p-5" data-testid="application-decision">
        <CardHeader title="Decision" />
        {a.status === 'approved' && manage ? (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <p className="text-sm">Approved {a.decided_at}. Make the lease when you have agreed the dates.</p>
            <Panel label="Make the lease" title="Make the lease" sub="The unit's listing is closed and a move-in checklist is started." action={leaseFromApplicationAction.bind(null, slug)} submit="Make lease" hidden={id1} testId="lease-from-application">
              <Text label="Starts" name="startsOn" type="date" defaultValue={a.move_in_on ?? today(ctx.tenant.timezone)} />
              <Text label="Term ends" name="termEndsOn" type="date" required={false} hint="Blank means month to month" />
              <Text label="Rent a month $" name="rent" inputMode="decimal" defaultValue={dollars(a.rent)} />
              <Text label="Deposit $" name="deposit" inputMode="decimal" required={false} defaultValue={dollars(a.deposit)} />
            </Panel>
          </div>
        ) : a.status === 'leased' && a.lease_id ? (
          <p className="mt-3 text-sm">Lease made. <Link href={`/${slug}/leasing/leases/${a.lease_id}`} className="font-semibold text-accent-text hover:underline">Open the lease</Link></p>
        ) : a.status === 'denied' ? (
          <div className="mt-3 text-sm"><p>Declined {a.decided_at}: {a.decision_reason}</p>{a.adverse_action_sent_at && <p className="text-fg-3">Adverse action notice sent {a.adverse_action_sent_at}.</p>}</div>
        ) : a.status === 'withdrawn' ? <p className="mt-3 text-sm text-fg-3">Withdrawn.</p> : manage ? (
          <div className="mt-3 flex flex-col gap-3">
            {a.screeningRequired && !r && <Notice kind="info">A screening report is needed before approving. You can change this in Settings.</Notice>}
            <div className="flex flex-wrap gap-2">
              {(!a.screeningRequired || r) && <ActionForm action={decideApplicationAction.bind(null, slug)} submit="Approve" hidden={{ ...id1, decision: 'approved' }} testId="approve-application" />}
              <Panel label="Decline" title="Decline the application" sub={r ? 'The screening report was used, so the applicant is sent the adverse action notice with the screening company\'s details.' : 'The applicant is told by email.'}
                action={decideApplicationAction.bind(null, slug)} submit="Decline" hidden={{ ...id1, decision: 'denied' }} variant="secondary" plus={false}>
                <Text label="Reason (kept on file)" name="reason" />
              </Panel>
              <ActionForm action={withdrawApplicationAction.bind(null, slug)} submit="Mark withdrawn" variant="ghost" hidden={id1} confirm="Mark this application withdrawn?" />
            </div>
          </div>
        ) : null}
      </Card>

      {a.status !== 'withdrawn' && a.status !== 'denied' && (
        <FormsSection slug={slug} tenantId={ctx.tenant.id} subject={{ type: 'application', id: a.id }} manage={manage} title="Application forms" testId="application-forms" />
      )}
    </Page>
  );
}
