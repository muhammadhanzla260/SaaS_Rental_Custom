import Link from 'next/link';
import { notFound } from 'next/navigation';
import { listBills, listDocuments, listVendors, repairOps, workOrderDetail, WO_CATEGORY_LABELS } from '@rental/property/server';
import { Card, CardHeader, EmptyState, PageTitle, Pill } from '@rental/ui';
import {
  acceptBillAction, addBillAction, assessWorkOrderAction, assignVendorAction, cancelWorkOrderAction, completeWorkOrderAction, requestContributionAction, scheduleWorkOrderAction,
  setEstimateAction, voidBillAction, workOrderNoteAction,
} from '@/server/actions/property';
import { acknowledgeAction, backupVendorAction, sendToBackupAction, tenantConfirmationAction } from '@/server/actions/operations';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../../action-form';
import { CopyLink } from '../../copy-link';
import { DocumentsTable, UploadDocument } from '../../documents-table';
import { APPROVAL, BILL_STATUS, PRIORITY, STATUS } from '../../maintenance-labels';
import { Panel } from '../../panel';
import { Choose, Page, Table, Text, today, usd, dollars } from '../../ui';
import { FilePick } from '../../file-pick';
import { PhotoGrid } from '../../repair-view';

export const metadata = { title: 'Work order' };

export default async function WorkOrderPage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const ctx = await pageContext(slug, 'property.view');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const w = await workOrderDetail(db, ctx.tenant.id, id);
  if (!w) notFound();
  const [vendors, bills, docs, ops] = await Promise.all([listVendors(db, ctx.tenant.id), listBills(db, ctx.tenant.id, { workOrderId: id }), listDocuments(db, ctx.tenant.id, { subjectType: 'work_order', subjectId: id }), repairOps(db, ctx.tenant.id, id)]);
  const manage = ctx.can('property.manage');
  const money = ctx.can('property.money');
  const open = w.status !== 'completed' && w.status !== 'cancelled';
  const ap = APPROVAL[w.approval];
  const ready = vendors.filter((v) => v.active);
  const photos = docs.filter((d) => d.kind === 'photo').reverse();
  const photoHref = (doc: string) => `/${slug}/documents/${doc}`;
  // A request from outside the office is checked first: urgent or not, and the cost.
  const check = manage && open && !w.assessed && !w.vendor && (w.source === 'tenant' || w.source === 'owner') && !w.estimate;
  const short = w.estimate !== null && Number(w.held) < Number(w.estimate);
  const when = (v: string) => new Date(v).toLocaleString(ctx.tenant.locale, { timeZone: ctx.tenant.timezone, dateStyle: 'medium', timeStyle: 'short' });

  return (
    <Page>
      <Link href={`/${slug}/maintenance`} className="inline-flex min-h-11 items-center text-sm font-semibold text-accent-text hover:underline">← Maintenance</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageTitle title={`${w.number} ${w.title}`} sub={`${w.property}${w.tenant ? ` · tenant ${w.tenant}` : ''} · ${WO_CATEGORY_LABELS[w.category as keyof typeof WO_CATEGORY_LABELS]}`} />
        <span className="flex flex-wrap gap-2" data-testid="wo-status">
          {w.priority !== 'normal' && <Pill tone={PRIORITY[w.priority as keyof typeof PRIORITY][1]}>{PRIORITY[w.priority as keyof typeof PRIORITY][0]}</Pill>}
          <Pill tone={STATUS[w.status as keyof typeof STATUS][1]}>{STATUS[w.status as keyof typeof STATUS][0]}</Pill>
          {ap && <Pill tone={ap[1]}>{ap[0]}</Pill>}
        </span>
      </div>

      <div className="grid gap-5 md:grid-cols-[1fr_340px] [&>*]:min-w-0">
        <div className="flex flex-col gap-5">
          {check && (
            <Card className="flex flex-col gap-4 border-warning p-5" data-testid="assess">
              <CardHeader title="Check this request" sub={`Look at the photos, then answer two questions. Up to ${usd(w.limits.owner)} goes ahead and the owner is emailed. Above that the owner is asked first${w.limits.urgentSkips ? ', unless it is urgent' : ', even if it is urgent'}.`} />
              {w.priority === 'emergency' && <p className="text-sm font-semibold text-danger">The {w.source} says it is urgent.</p>}
              <ActionForm action={assessWorkOrderAction.bind(null, slug)} submit="Save and continue" size="md" hidden={{ id }} className="flex flex-col items-start gap-4" testId="assess-form">
                <fieldset className="flex flex-col gap-2 text-sm">
                  <legend className="mb-1 font-semibold">Is it really urgent?</legend>
                  <label className="flex items-center gap-2"><input type="radio" name="urgent" value="yes" required /> Yes, it needs attention now</label>
                  <label className="flex items-center gap-2"><input type="radio" name="urgent" value="no" required /> No, it can wait a few days</label>
                </fieldset>
                <Text label="Expected cost $" name="estimate" inputMode="decimal" required={false} hint="Not sure? Leave it empty and ask a vendor for a price." />
              </ActionForm>
            </Card>
          )}
          {photos.length > 0 && (
            <Card className="flex flex-col gap-3 p-5" data-testid="wo-photos">
              <CardHeader title="Photos" sub="Tap one to see it full size." />
              <PhotoGrid photos={photos.filter((d) => !d.proof)} href={photoHref} label="The problem" />
              {photos.some((d) => d.proof) && <><p className="text-sm font-semibold">Finished work</p><PhotoGrid photos={photos.filter((d) => d.proof)} href={photoHref} label="Finished work" /></>}
            </Card>
          )}
          <Card className="p-5">
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <div><dt className="text-fg-3">Expected cost</dt><dd className="mono font-semibold">{w.estimate ? usd(w.estimate) : 'Not set'}</dd></div>
              <div><dt className="text-fg-3">Vendor</dt><dd className="font-semibold">{w.vendor ?? 'Not sent yet'}</dd></div>
              <div><dt className="text-fg-3">Date</dt><dd className="font-semibold">{w.scheduledOn ?? '-'}</dd></div>
            </dl>
            <p className={`mt-3 text-sm ${short ? 'font-semibold text-warning' : 'text-fg-3'}`} data-testid="held">The owner has {usd(w.held)} with you for this home, repair reserve included.{short ? ' That is less than the cost: use "Ask owner for money".' : ''}</p>
            {w.description && <p className="mt-4 whitespace-pre-line text-sm">{w.description}</p>}
            {w.entryNote && <p className="mt-3 text-sm text-fg-2"><strong>Access:</strong> {w.entryNote}</p>}
            {w.completionNote && <p className="mt-3 text-sm text-fg-2"><strong>Done:</strong> {w.completionNote}</p>}
            {w.vendorResponse && (
              <p className="mt-3 text-sm" data-testid="vendor-response">
                <Pill tone={w.vendorResponse === 'accepted' ? 'success' : 'danger'}>{w.vendorResponse === 'accepted' ? 'Vendor accepted' : 'Vendor turned it down'}</Pill>
                {w.vendorDeclineReason && <span className="ms-2 text-fg-2">{w.vendorDeclineReason}</span>}
              </p>
            )}
            {w.vendorEstimate && (
              <div className="mt-3 flex flex-wrap items-center gap-3 rounded-md bg-surface-2 p-3 text-sm" data-testid="vendor-estimate">
                <span>Vendor&apos;s estimate: <strong className="mono">{usd(w.vendorEstimate)}</strong>{w.vendorEstimateNote ? ` · ${w.vendorEstimateNote}` : ''}</span>
                {manage && open && w.estimate !== w.vendorEstimate && (
                  <ActionForm action={setEstimateAction.bind(null, slug)} submit="Use as expected cost" variant="secondary" hidden={{ id, estimate: dollars(w.vendorEstimate) }} />
                )}
              </div>
            )}
            {w.hasLink && <p className="mt-3 text-xs text-fg-3">The vendor has a job link until {w.linkExpires?.slice(0, 10)}. Sending again makes a new link and the old one stops working.</p>}
            {manage && w.jobLink && <div className="mt-3"><CopyLink url={w.jobLink} label="Vendor's job link (private: share only with the vendor)" testId="job-link" /></div>}
          </Card>

          {ops && (
            <Card className="flex flex-col gap-3 p-5" data-testid="repair-ops">
              <CardHeader title="Service targets" sub="Acknowledged, vendor on site, work done, then the tenant confirms it is fixed." />
              <ul className="grid gap-2 text-sm sm:grid-cols-2">
                <li><span className="text-fg-3">Acknowledged: </span>{ops.acknowledgedAt ? <>{ops.ackWasLate && <Pill tone="danger">Late</Pill>} {ops.acknowledgedAt} by {ops.acknowledgedBy}{ops.ackDueAt && ` (due ${ops.ackDueAt})`}</> : <>{ops.ackLate ? <Pill tone="danger">Late</Pill> : 'Not yet'}{ops.ackDueAt && ` · due ${ops.ackDueAt}`}</>}</li>
                <li><span className="text-fg-3">After hours: </span>{ops.afterHours ? 'Yes' : 'No'}{ops.escalatedAt && ` · escalated ${ops.escalatedAt}`}</li>
                <li><span className="text-fg-3">Vendor on site: </span>{ops.vendorArrivedAt ?? '-'}</li>
                <li><span className="text-fg-3">Work done: </span>{ops.workDoneAt ?? '-'}{ops.workDoneNote ? ` · ${ops.workDoneNote}` : ''}</li>
                <li><span className="text-fg-3">Tenant says: </span>{ops.tenantConfirmation ? <Pill tone={ops.tenantConfirmation === 'fixed' ? 'success' : 'danger'}>{ops.tenantConfirmation === 'fixed' ? 'Fixed' : 'Not fixed'}</Pill> : '-'}{ops.tenantFeedback ? ` · ${ops.tenantFeedback}` : ''}</li>
                <li><span className="text-fg-3">Backup vendor: </span>{ops.backupVendor ?? '-'}{ops.reopenedCount > 0 && ` · reopened ${ops.reopenedCount}×`}</li>
                {ops.ownerReplyDueAt && <li><span className="text-fg-3">Owner to answer by: </span>{ops.ownerReplyDueAt}</li>}
              </ul>
              {manage && (
                <div className="flex flex-wrap gap-2">
                  {open && !ops.acknowledgedAt && <ActionForm action={acknowledgeAction.bind(null, slug)} submit="Acknowledge" hidden={{ id }} testId="acknowledge" />}
                  {open && ready.length > 0 && (
                    <Panel label="Backup vendor" title="Backup vendor" sub="Ready to send if the first vendor turns it down or does not answer." action={backupVendorAction.bind(null, slug)} submit="Save" hidden={{ id }} variant="secondary" plus={false}>
                      <Choose label="Vendor" name="vendorPartyId" defaultValue={ops.backupVendorPartyId ?? ''}><option value="">None</option>{ready.filter((v) => v.partyId !== w.vendorPartyId).map((v) => <option key={v.partyId} value={v.partyId}>{v.name} ({v.trade})</option>)}</Choose>
                    </Panel>
                  )}
                  {open && ops.backupVendorPartyId && <ActionForm action={sendToBackupAction.bind(null, slug)} submit={`Send to ${ops.backupVendor}`} variant="secondary" hidden={{ id }} confirm="Send the job to the backup vendor? The first vendor's link stops working." />}
                  {w.status === 'completed' && !ops.tenantConfirmation && (
                    <Panel label="Record tenant's answer" title="Did the tenant say it is fixed?" sub="If they told you by phone. Not fixed reopens the job." action={tenantConfirmationAction.bind(null, slug)} submit="Save" hidden={{ id }} variant="secondary" plus={false}>
                      <Choose label="Answer" name="fixed" defaultValue="yes"><option value="yes">Fixed</option><option value="no">Not fixed</option></Choose>
                      <Text label="What they said" name="feedback" required={false} />
                    </Panel>
                  )}
                </div>
              )}
            </Card>
          )}

          {w.approvals.length > 0 && (
            <Card className="p-5">
              <CardHeader title="Approvals" />
              <ul className="mt-3 flex flex-col gap-2 text-sm">
                {w.approvals.map((a) => (
                  <li key={a.id} className="flex flex-wrap justify-between gap-2"><span>{a.level === 'owner' ? 'Owner' : 'Second team member'} · {usd(a.amount)}{a.note ? ` · ${a.note}` : ''}</span>
                    <Pill tone={a.status === 'approved' ? 'success' : a.status === 'declined' ? 'danger' : a.status === 'pending' ? 'warning' : 'neutral'}>{a.status === 'pending' ? 'Waiting' : a.status[0]!.toUpperCase() + a.status.slice(1)}</Pill></li>
                ))}
              </ul>
            </Card>
          )}

          <Card className="p-0" data-testid="wo-bills">
            <div className="flex flex-wrap items-center justify-between gap-2 p-5 pb-2">
              <CardHeader title="Bills" sub="Paid from the owner's money in trust on the Bills page." />
              {money && ready.length > 0 && (
                <Panel label="Enter bill" title="Enter the vendor's bill" action={addBillAction.bind(null, slug)} submit="Save bill" hidden={{ for: `job:${id}` }} variant="secondary" testId="bill-form">
                  <Choose label="Vendor" name="vendorPartyId" defaultValue={w.vendorPartyId ?? undefined}>{ready.map((v) => <option key={v.partyId} value={v.partyId}>{v.name}</option>)}</Choose>
                  <Text label="Amount $" name="amount" inputMode="decimal" />
                  <Text label="Invoice number" name="invoiceNumber" required={false} hint="Stops the same invoice being entered twice" />
                  <Text label="Bill date" name="billDate" type="date" defaultValue={today(ctx.tenant.timezone)} />
                  <Text label="Due" name="dueOn" type="date" required={false} />
                  <FilePick name="file" label="Invoice file (optional)" button="Attach the invoice" accept="application/pdf,image/*" />
                </Panel>
              )}
            </div>
            {bills.length === 0 ? <EmptyState title="No bills yet" /> : (
              <Table head={['Vendor', 'Invoice', 'Amount', 'Status', '']}>
                {bills.map((b) => (
                  <tr key={b.id}>
                    <td>{b.vendor}</td><td>{b.invoice ?? '-'}</td>
                    <td className="mono">{usd(b.amount)}{Number(b.markup) > 0 && <span className="block text-xs text-fg-3">+ {usd(b.markup)} fee</span>}</td>
                    <td><Pill tone={BILL_STATUS[b.status as keyof typeof BILL_STATUS][1]}>{BILL_STATUS[b.status as keyof typeof BILL_STATUS][0]}</Pill>{b.approval === 'pending' && <span className="block text-xs text-warning">waiting for approval</span>}</td>
                    <td className="flex justify-end gap-2">
                      {money && b.status === 'submitted' && <ActionForm action={acceptBillAction.bind(null, slug)} submit="Accept" hidden={{ id: b.id }} />}
                      {money && (b.status === 'submitted' || b.status === 'open') && (
                        <Panel label="Void" title="Void this bill" action={voidBillAction.bind(null, slug)} submit="Void bill" hidden={{ id: b.id }} variant="secondary" plus={false}>
                          <Text label="Why" name="reason" />
                        </Panel>
                      )}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>

          <Card className="p-0">
            <div className="flex flex-wrap items-center justify-between gap-2 p-5 pb-2">
              <CardHeader title="Photos and papers" sub="Shared with the owner if you tick it. Vendors can add photos through their link." />
              {manage && <UploadDocument slug={slug} subject={{ type: 'work_order', id, name: w.number }} label="Add photo" defaultKind="photo" variant="secondary" />}
            </div>
            <DocumentsTable slug={slug} docs={docs} manage={manage} showSubject={false} empty="No photos yet" />
          </Card>

          <Card className="p-5" data-testid="wo-history">
            <CardHeader title="History" />
            <ol className="mt-3 flex flex-col gap-3 text-sm">
              {w.events.map((e) => (
                <li key={e.id} className="border-l-2 border-subtle pl-3">
                  <p>{e.body}</p>
                  <p className="text-xs text-fg-3">{when(e.at)} · {e.by}{e.tenant ? ' · tenant can see' : ''}</p>
                </li>
              ))}
            </ol>
            {manage && (
              <ActionForm action={workOrderNoteAction.bind(null, slug)} submit="Add note" variant="secondary" hidden={{ id }} reset className="mt-4 flex flex-wrap items-end gap-3">
                <Text label="Note" name="body" />
                <label className="flex min-h-11 items-center gap-2 pb-2 text-sm"><input type="checkbox" name="tenant" className="size-5 shrink-0" /> Tenant can see it</label>
              </ActionForm>
            )}
          </Card>
        </div>

        {manage && open && (
          <aside className="flex flex-col gap-3" data-testid="wo-actions">
            <Card className="flex flex-col gap-3 p-4">
              <p className="text-sm font-semibold">Next steps</p>
              <Panel label={w.estimate ? 'Change cost' : 'Set cost'} title="Expected cost" sub="Approvals are asked for again if the new cost needs them." action={setEstimateAction.bind(null, slug)} submit="Save cost" hidden={{ id }} variant="secondary" plus={false} testId="estimate-form">
                <Text label="Expected cost $" name="estimate" inputMode="decimal" defaultValue={w.estimate ? dollars(w.estimate) : undefined} />
              </Panel>
              {ready.length === 0 ? <p className="text-sm text-fg-3">Add a vendor on the <Link href={`/${slug}/vendors`} className="text-accent-text hover:underline">Vendors</Link> page to send this job.</p> : (
                <Panel label={w.vendor ? 'Send again' : w.estimate ? 'Send to vendor' : 'Ask for a price'} title={w.estimate ? 'Send the job to a vendor' : 'Ask a vendor for a price'} sub={w.estimate ? 'They get an email (and a text, if set up) with a private link to the job and its photos.' : 'No cost is set, so they are asked for a price first and told not to start. Set the cost when it arrives; they are told to go ahead once it is agreed.'} action={assignVendorAction.bind(null, slug)} submit="Send job" hidden={{ id }} plus={false} testId="assign-form">
                  <Choose label="Vendor" name="vendorPartyId" defaultValue={w.vendorPartyId ?? undefined}>{ready.map((v) => <option key={v.partyId} value={v.partyId}>{v.name} ({v.trade}){v.insurance === 'ok' || v.insurance === 'expiring' ? '' : ' - insurance missing'}</option>)}</Choose>
                  <Text label="Date (if agreed)" name="scheduledOn" type="date" required={false} />
                </Panel>
              )}
              {w.vendor && (
                <Panel label="Set date" title="When is the vendor coming?" sub="The tenant is told." action={scheduleWorkOrderAction.bind(null, slug)} submit="Save date" hidden={{ id }} variant="secondary" plus={false}>
                  <Text label="Date" name="scheduledOn" type="date" defaultValue={w.scheduledOn ?? undefined} />
                </Panel>
              )}
              <Panel label="Mark done" title="Mark the job done" sub="The tenant and the owner are told. The owner sees the photos." action={completeWorkOrderAction.bind(null, slug)} submit="Mark done" hidden={{ id }} variant="secondary" plus={false}>
                <FilePick name="photos" label="Photos of the finished work (up to 3)" button="Add photos" accept="image/*" multiple photo hint="The owner sees these as proof." />
                <Text label="What was done" name="note" required={false} />
                <Text label="No photo? Say why" name="noPhoto" required={false} hint="Only if you have none." />
              </Panel>
              {money && (
                <Panel label="Ask owner for money" title="Ask the owner to add money" sub="When the repair costs more than the owner has with you. Split by ownership share if there are several owners." action={requestContributionAction.bind(null, slug)} submit="Send request" hidden={{ propertyId: w.propertyId, workOrderId: id }} variant="secondary" plus={false}>
                  <Text label="Amount $" name="amount" inputMode="decimal" />
                  <Text label="What it is for" name="reason" defaultValue={`${w.number} ${w.title}`} />
                </Panel>
              )}
              <Panel label="Cancel job" title="Cancel this job" action={cancelWorkOrderAction.bind(null, slug)} submit="Cancel job" hidden={{ id }} variant="secondary" plus={false}>
                <Text label="Why" name="reason" />
              </Panel>
            </Card>
          </aside>
        )}
      </div>
    </Page>
  );
}
