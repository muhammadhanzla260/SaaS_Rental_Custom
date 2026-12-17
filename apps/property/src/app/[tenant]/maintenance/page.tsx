import Link from 'next/link';
import { listOnCall, listWorkOrders, pendingApprovalsPage, propertyChoices, repairQueue, teamMembers, WO_CATEGORIES, WO_CATEGORY_LABELS, WO_PRIORITIES } from '@rental/property/server';
import { Card, CardHeader, EmptyState, PageTitle, Pill } from '@rental/ui';
import { createWorkOrderAction, recordOwnerApprovalAction, staffApprovalAction } from '@/server/actions/property';
import { acknowledgeAction, addOnCallAction, removeOnCallAction } from '@/server/actions/operations';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Panel } from '../panel';
import { APPROVAL, PRIORITY, STATUS } from '../maintenance-labels';
import { Choose, Page, Pager, Table, Text, today, usd } from '../ui';

export const metadata = { title: 'Maintenance' };


export default async function MaintenancePage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ show?: string; approvals?: string }> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const all = sp.show === 'all';
  const ctx = await pageContext(slug, 'property.view');
  const [jobs, approvals, properties, queue, shifts, team] = await Promise.all([listWorkOrders(db, ctx.tenant.id, { open: !all }), pendingApprovalsPage(db, ctx.tenant.id, { page: Number(sp.approvals) }), propertyChoices(db, ctx.tenant.id),
    repairQueue(db, ctx.tenant.id), listOnCall(db, ctx.tenant.id), teamMembers(db, ctx.tenant.id)]);
  const manage = ctx.can('property.manage');
  const approve = ctx.can('property.approve');
  const base = `/${slug}/maintenance`;

  return (
    <Page>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageTitle title="Maintenance" sub="Repairs from report to done. Costs above the owner's limit wait for the owner; above the company limit, for a second team member (Property settings)." />
        {manage && properties.length > 0 && (
          <Panel label="New work order" title="Report a repair" sub="Add the cost now if you know it; approvals are asked for automatically." action={createWorkOrderAction.bind(null, slug)} submit="Create work order" testId="new-work-order">
            <Choose label="Property" name="propertyId">{properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Choose>
            <Text label="What needs fixing" name="title" placeholder="Kitchen sink leaking" />
            <Text label="Details" name="description" required={false} />
            <Choose label="Kind of work" name="category" defaultValue="general">{WO_CATEGORIES.map((c) => <option key={c} value={c}>{WO_CATEGORY_LABELS[c]}</option>)}</Choose>
            <Choose label="How urgent" name="priority" defaultValue="normal">{WO_PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY[p][0]}</option>)}</Choose>
            <Text label="Expected cost $" name="estimate" inputMode="decimal" required={false} hint="Leave empty until you have a quote" />
            <Text label="Access for the vendor" name="entryNote" required={false} hint="Lockbox code, pets, best times" />
          </Panel>
        )}
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        <Card className="p-5" data-testid="ack-queue">
          <CardHeader title={`Waiting to be acknowledged (${queue.unacknowledged.length})`} sub="Emergencies must be acknowledged around the clock, routine jobs within business days, using the times in Settings (Service targets). Late ones alert the person on call and the approvers." />
          {queue.unacknowledged.length === 0 ? <p className="mt-3 text-sm text-fg-3">Every open job has been acknowledged.</p> : (
            <ul className="mt-3 flex flex-col divide-y divide-subtle text-sm">
              {queue.unacknowledged.map((q) => (
                <li key={q.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="ack-row">
                  <span><Link href={`${base}/${q.id}`} className="font-semibold text-accent-text hover:underline">{q.number} {q.title}</Link>
                    <span className="block text-xs text-fg-3">{q.property}{q.afterHours ? ' · after hours' : ''} · due {q.due}</span></span>
                  <span className="flex items-center gap-2">{q.late && <Pill tone="danger">Late</Pill>}{q.priority === 'emergency' && <Pill tone="danger">Emergency</Pill>}
                    {manage && <ActionForm action={acknowledgeAction.bind(null, slug)} submit="Acknowledge" variant="secondary" hidden={{ id: q.id }} />}</span>
                </li>
              ))}
            </ul>
          )}
          {queue.awaitingTenant.length > 0 && (
            <>
              <p className="mt-4 text-sm font-semibold">Done, waiting for the tenant to confirm ({queue.awaitingTenant.length})</p>
              <ul className="mt-1 flex flex-col text-sm">{queue.awaitingTenant.map((q) => <li key={q.id}><Link href={`${base}/${q.id}`} className="text-accent-text hover:underline">{q.number} {q.title}</Link> <span className="text-xs text-fg-3">· {q.property} · done {q.completed}</span></li>)}</ul>
            </>
          )}
        </Card>
        <Card className="p-5" data-testid="on-call">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardHeader title="On call" sub={queue.oncall ? `Now: ${queue.oncall.name}${queue.oncall.phone ? ` · ${queue.oncall.phone}` : ''}. Emergencies alert them first.` : 'Nobody is on call now: emergencies alert every approver.'} />
            {manage && team.length > 0 && (
              <Panel label="Add shift" title="Add an on-call shift" action={addOnCallAction.bind(null, slug)} submit="Add" variant="secondary" testId="add-on-call">
                <Choose label="Who" name="userId">{team.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Choose>
                <Text label="From" name="startsOn" type="date" defaultValue={today(ctx.tenant.timezone)} />
                <Text label="To" name="endsOn" type="date" defaultValue={today(ctx.tenant.timezone)} />
                <Text label="Phone" name="phone" type="tel" required={false} />
                <Text label="Note" name="note" required={false} />
              </Panel>
            )}
          </div>
          {shifts.length === 0 ? <p className="mt-3 text-sm text-fg-3">No shifts planned.</p> : (
            <ul className="mt-3 flex flex-col divide-y divide-subtle text-sm">
              {shifts.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>{s.name} · <span className="mono">{s.startsOn} to {s.endsOn}</span>{s.phone ? ` · ${s.phone}` : ''}{s.now && <Pill tone="success">Now</Pill>}</span>
                  {manage && <ActionForm action={removeOnCallAction.bind(null, slug)} submit="Remove" variant="ghost" hidden={{ id: s.id }} />}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {approvals.total > 0 && (
        <Card className="p-5" data-testid="approvals">
          <CardHeader title={`Waiting for approval (${approvals.total})`} sub="Owner approvals usually come from the owner portal. If the owner tells you by phone or email, record it here." />
          <div className="mt-3 flex flex-col divide-y divide-subtle">
            {approvals.rows.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid="approval">
                <div className="min-w-0">
                  <p className="font-semibold">{a.what} · {usd(a.amount)}</p>
                  <p className="text-sm text-fg-3">{a.property} · {a.level === 'owner' ? 'Needs the owner' : 'Needs a second team member'} · asked by {a.requestedByName}
                    {a.workOrderId && <> · <Link href={`${base}/${a.workOrderId}`} className="text-accent-text hover:underline">open job</Link></>}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {a.level === 'staff' && approve && a.requestedBy !== ctx.user.id && (
                    <>
                      <ActionForm action={staffApprovalAction.bind(null, slug)} submit="Approve" hidden={{ id: a.id, decision: 'approved' }} />
                      <ActionForm action={staffApprovalAction.bind(null, slug)} submit="Decline" variant="secondary" hidden={{ id: a.id, decision: 'declined' }} />
                    </>
                  )}
                  {a.level === 'staff' && a.requestedBy === ctx.user.id && <Pill tone="neutral">Someone else approves</Pill>}
                  {a.level === 'owner' && manage && (
                    <Panel label="Record owner's answer" title="What did the owner say?" sub={`${a.what}, ${usd(a.amount)}`} action={recordOwnerApprovalAction.bind(null, slug)} submit="Save" hidden={{ id: a.id }} variant="secondary" plus={false}>
                      <Choose label="Answer" name="decision"><option value="approved">Approved</option><option value="declined">Declined</option></Choose>
                      <Text label="How they told you" name="note" placeholder="Phoned on Tuesday, said go ahead" />
                    </Panel>
                  )}
                </div>
              </div>
            ))}
          </div>
          {approvals.pages > 1 && <Pager base={base} param="approvals" page={approvals.page} pages={approvals.pages} total={approvals.total} size={approvals.size} query={{ show: all ? 'all' : undefined }} testId="approvals-pager" />}
        </Card>
      )}

      <Card className="p-0" data-testid="work-orders">
        <div className="flex flex-wrap items-center justify-between gap-2 p-5 pb-2">
          <CardHeader title={all ? 'All work orders' : 'Open work orders'} />
          <Link href={all ? base : `${base}?show=all`} className="text-sm font-semibold text-accent-text hover:underline">{all ? 'Show open only' : 'Show all, including done'}</Link>
        </div>
        {jobs.length === 0 ? <EmptyState title={all ? 'No work orders yet' : 'Nothing open'} sub="Report a repair to start." /> : (
          <Table head={['Job', 'Property', 'Vendor', 'Cost', 'Status']}>
            {jobs.map((j) => {
              const ap = APPROVAL[j.approval];
              return (
                <tr key={j.id} data-testid="work-order-row">
                  <td><Link href={`${base}/${j.id}`} className="font-semibold text-accent-text hover:underline">{j.number} {j.title}</Link>
                    <span className="mt-0.5 flex flex-wrap gap-1">{j.priority !== 'normal' && <Pill tone={PRIORITY[j.priority as keyof typeof PRIORITY][1]}>{PRIORITY[j.priority as keyof typeof PRIORITY][0]}</Pill>}
                      <span className="text-xs text-fg-3">{WO_CATEGORY_LABELS[j.category as keyof typeof WO_CATEGORY_LABELS]}{j.source !== 'staff' ? ` · from the ${j.source}` : ''}</span></span></td>
                  <td>{j.property}</td>
                  <td>{j.vendor ?? <span className="text-fg-3">Not sent yet</span>}{j.scheduledOn && <span className="block text-xs text-fg-3">{j.scheduledOn}</span>}</td>
                  <td className="mono">{j.estimate ? usd(j.estimate) : '-'}{Number(j.billed) > 0 && <span className="block text-xs text-fg-3">billed {usd(j.billed)}</span>}</td>
                  <td><span className="flex flex-col items-start gap-1"><Pill tone={STATUS[j.status as keyof typeof STATUS][1]}>{STATUS[j.status as keyof typeof STATUS][0]}</Pill>{ap && <Pill tone={ap[1]}>{ap[0]}</Pill>}</span></td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
    </Page>
  );
}
