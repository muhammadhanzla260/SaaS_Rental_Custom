import Link from 'next/link';
import { listBills, listOwnerContributions, listProperties, listVendorBatches, listVendors } from '@rental/property/server';
import { Card, CardHeader, EmptyState, PageTitle, Pill } from '@rental/ui';
import {
  acceptBillAction, addBillAction, approveVendorPaymentsAction, cancelContributionAction, clearContributionAction, markVendorPaymentsSentAction,
  prepareVendorPaymentsAction, recordContributionAction, requestContributionAction, returnReserveAction, contributionBackAction, voidBillAction, voidVendorPaymentsAction,
} from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { CameBack } from '../came-back';
import { BILL_STATUS } from '../maintenance-labels';
import { CopyLink } from '../owner-leads/[id]/copy-link';
import { Panel } from '../panel';
import { Choose, Page, Table, Text, today, usd, dollars } from '../ui';
import { FilePick } from '../file-pick';

export const metadata = { title: 'Bills' };

export default async function BillsPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ show?: string }> }) {
  const { tenant: slug } = await params;
  const all = (await searchParams).show === 'all';
  const ctx = await pageContext(slug, 'property.view');
  const [bills, batches, contributions, vendors, properties] = await Promise.all([
    listBills(db, ctx.tenant.id, { unpaid: !all }), listVendorBatches(db, ctx.tenant.id), listOwnerContributions(db, ctx.tenant.id), listVendors(db, ctx.tenant.id), listProperties(db, ctx.tenant.id),
  ]);
  const money = ctx.can('property.money');
  const approve = ctx.can('property.approve');
  const ready = vendors.filter((v) => v.active);
  const waiting = batches.find((b) => b.status === 'prepared');

  return (
    <Page>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageTitle title="Bills" sub="Vendor bills, paid from each owner's money in trust. One person prepares the payments and another approves. Nothing is paid that an owner cannot cover." />
        <div className="flex flex-wrap gap-2">
          {money && ready.length > 0 && properties.length > 0 && (
            <Panel label="Enter bill" title="Enter a vendor bill" sub="For a bill with a job, open the job instead." action={addBillAction.bind(null, slug)} submit="Save bill" testId="bill-form" variant="secondary">
              <Choose label="Vendor" name="vendorPartyId">{ready.map((v) => <option key={v.partyId} value={v.partyId}>{v.name}</option>)}</Choose>
              <Choose label="Property" name="for">{properties.map((p) => <option key={p.id} value={`property:${p.id}`}>{p.name}</option>)}</Choose>
              <Text label="What for" name="description" placeholder="Monthly yard care" required={false} />
              <Text label="Amount $" name="amount" inputMode="decimal" />
              <Text label="Invoice number" name="invoiceNumber" required={false} />
              <Text label="Bill date" name="billDate" type="date" defaultValue={today(ctx.tenant.timezone)} />
              <Text label="Due" name="dueOn" type="date" required={false} />
              <FilePick name="file" label="Invoice file (optional)" button="Attach the invoice" accept="application/pdf,image/*" />
            </Panel>
          )}
          {money && !waiting && <ActionForm action={prepareVendorPaymentsAction.bind(null, slug)} submit="Prepare vendor payments" testId="prepare-vendor-payments" />}
        </div>
      </div>

      {batches.length > 0 && (
        <Card className="p-5" data-testid="vendor-batches">
          <CardHeader title="Vendor payment batches" />
          <div className="mt-3 flex flex-col gap-4">
            {batches.slice(0, 6).map((b) => (
              <div key={b.id} className="rounded-xl border border-subtle p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">{usd(b.total)} · {b.count} bill{b.count === 1 ? '' : 's'} <span className="text-sm font-normal text-fg-3">prepared by {b.preparedByName}, {b.preparedAt}</span></p>
                  <Pill tone={b.status === 'sent' ? 'success' : b.status === 'approved' ? 'info' : 'warning'}>{b.status === 'prepared' ? 'Waiting for a second person' : b.status === 'approved' ? 'Approved: send the money' : 'Sent'}</Pill>
                </div>
                <Table fit head={['Vendor', 'Property', 'Amount', 'How', 'Check / reference', '']}>
                  {b.lines.map((l) => <tr key={l.itemId}><td>{l.vendor}</td><td>{l.property}</td><td className="mono">{usd(l.amount)}</td><td>{l.method === 'check' ? 'Check' : 'Bank transfer'}</td><td>{l.reference ?? '-'}</td><td>{l.back ? <Pill tone="danger">Came back: bill is open again</Pill> : approve && (b.status === 'approved' || b.status === 'sent') && <CameBack slug={slug} kind="vendor" id={l.itemId} to={l.vendor} amount={usd(l.amount)} />}</td></tr>)}
                </Table>
                <div className="mt-3 flex flex-wrap gap-2">
                  {b.status === 'prepared' && approve && b.preparedBy !== ctx.user.id && <ActionForm action={approveVendorPaymentsAction.bind(null, slug)} submit="Approve payments" hidden={{ id: b.id }} confirm="Approve these vendor payments? They are recorded against each owner's money." />}
                  {b.status === 'prepared' && b.preparedBy === ctx.user.id && <Pill tone="neutral">Someone else approves</Pill>}
                  {b.status === 'prepared' && money && <ActionForm action={voidVendorPaymentsAction.bind(null, slug)} submit="Void" variant="secondary" hidden={{ id: b.id }} />}
                  {b.status === 'approved' && money && (
                    <Panel label="Mark sent" title="Checks written, transfers sent" sub="Record check numbers or bank references if you like." action={markVendorPaymentsSentAction.bind(null, slug)} submit="Mark sent" hidden={{ id: b.id }} plus={false}>
                      {b.lines.map((l) => <Text key={l.itemId} label={`${l.vendor} ${usd(l.amount)}`} name={`ref:${l.itemId}`} required={false} />)}
                    </Panel>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card className="p-0" data-testid="bills">
        <div className="flex flex-wrap items-center justify-between gap-2 p-5 pb-2">
          <CardHeader title={all ? 'All bills' : 'Bills to pay'} />
          <Link href={all ? `/${slug}/bills` : `/${slug}/bills?show=all`} className="text-sm font-semibold text-accent-text hover:underline">{all ? 'Show unpaid only' : 'Show all, including paid'}</Link>
        </div>
        {bills.length === 0 ? <EmptyState title="No bills to pay" sub="Enter a vendor bill, or open a job to bill it." /> : (
          <Table head={['Vendor', 'For', 'Due', 'Amount', 'Status', '']}>
            {bills.map((b) => (
              <tr key={b.id} data-testid="bill-row">
                <td className="font-medium">{b.vendor}{b.invoice && <span className="block text-xs text-fg-3">Invoice {b.invoice}</span>}</td>
                <td>{b.workOrderId ? <Link href={`/${slug}/maintenance/${b.workOrderId}`} className="text-accent-text hover:underline">{b.workOrder}</Link> : b.description}<span className="block text-xs text-fg-3">{b.property}</span></td>
                <td className="mono">{b.dueOn}</td>
                <td className="mono">{usd(b.amount)}{Number(b.markup) > 0 && <span className="block text-xs text-fg-3">+ {usd(b.markup)} fee</span>}</td>
                <td><Pill tone={BILL_STATUS[b.status as keyof typeof BILL_STATUS][1]}>{BILL_STATUS[b.status as keyof typeof BILL_STATUS][0]}</Pill>
                  {b.approval === 'pending' && <span className="block text-xs text-warning">waiting for approval</span>}{b.approval === 'declined' && <span className="block text-xs text-danger">approval declined</span>}</td>
                <td><div className="flex justify-end gap-2">
                  {b.documentId && <a href={`/${slug}/documents/${b.documentId}`} target="_blank" rel="noopener" className="text-sm text-accent-text hover:underline">Invoice</a>}
                  {money && b.status === 'submitted' && <ActionForm action={acceptBillAction.bind(null, slug)} submit="Accept" hidden={{ id: b.id }} />}
                  {money && (b.status === 'submitted' || b.status === 'open') && (
                    <Panel label="Void" title="Void this bill" action={voidBillAction.bind(null, slug)} submit="Void bill" hidden={{ id: b.id }} variant="secondary" plus={false}><Text label="Why" name="reason" /></Panel>
                  )}
                </div></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-0" data-testid="contributions">
        <div className="flex flex-wrap items-center justify-between gap-2 p-5 pb-2">
          <CardHeader title="Money asked of owners" sub="The repair reserve is asked for by itself when an owner signs. Owners pay from a link and it shows here by itself. Use the buttons only for checks and transfers." />
          {money && properties.length > 0 && (
            <Panel label="Ask an owner" title="Ask an owner to add money" sub="Split by share between owners." action={requestContributionAction.bind(null, slug)} submit="Send request" variant="secondary">
              <Choose label="Property" name="propertyId">{properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Choose>
              <Text label="Amount $" name="amount" inputMode="decimal" />
              <Text label="What it is for" name="reason" />
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="isReserve" className="mt-1" /> <span>This is the repair reserve (refunded if the home is not rented, less repairs paid from it)</span></label>
            </Panel>
          )}
        </div>
        {contributions.length === 0 ? <EmptyState title="No requests" /> : (
          <Table head={['Owner', 'Property', 'Asked', 'For', 'Status', '']}>
            {contributions.map((c) => (
              <tr key={c.id}>
                <td>{c.owner}</td><td>{c.property}</td><td className="mono">{usd(c.amount)}</td><td>{c.reason}</td>
                <td><Pill tone={c.status === 'requested' ? 'warning' : c.cleared ? 'success' : 'info'}>{c.status === 'requested' ? 'Waiting' : c.returning ? 'Going back to the owner' : c.cleared ? `Received ${usd(c.received!)}` : `Received ${usd(c.received!)}, clearing`}</Pill>{c.online && <span className="block text-xs text-fg-3">Paid online{c.cleared ? '' : ': the bank confirms it by itself'}</span>}</td>
                <td><div className="flex flex-wrap justify-end gap-2">
                  {money && c.link && <CopyLink url={c.link} label="Copy payment link" hint="" />}
                  {money && c.canReturn && Number(c.left) > 0 && <ActionForm action={returnReserveAction.bind(null, slug)} submit={`Return ${usd(c.left)}`} variant="secondary" hidden={{ id: c.id }} testId="return-reserve" confirm={`Return ${usd(c.left)} of the repair reserve to ${c.owner}?${Number(c.left) < Number(c.received) ? ` ${usd(Number(c.received) - Number(c.left))} was spent on this home.` : ''} It goes out with the next owner payout, after a second person approves it.`} />}
                  {money && c.status === 'requested' && (
                    <Panel label="Paid by check" title={`Money from ${c.owner}`} action={recordContributionAction.bind(null, slug)} submit="Record" hidden={{ id: c.id }} plus={false}>
                      <Text label="Amount $" name="amount" inputMode="decimal" defaultValue={dollars(c.amount)} />
                      <Choose label="How" name="method" defaultValue="check"><option value="check">Check (held until it clears)</option><option value="transfer_in">Bank transfer (already in)</option><option value="money_order">Money order</option><option value="cashiers_check">Cashier&apos;s check</option></Choose>
                    </Panel>
                  )}
                  {money && c.status === 'received' && !c.cleared && !c.online && <ActionForm action={clearContributionAction.bind(null, slug)} submit="Cleared" hidden={{ id: c.id }} />}
                  {approve && c.status === 'received' && !c.online && (
                    <Panel label="Bounced or undo" title={`Take back ${usd(c.received!)} from ${c.owner}`} sub="The money comes out of the books and the owner owes it again." action={contributionBackAction.bind(null, slug)} submit="Take it back" hidden={{ id: c.id }} variant="secondary" plus={false} testId="contribution-back">
                      <Choose label="What happened" name="why" defaultValue=""><option value="" disabled>Choose one</option><option value="bounced">Their bank returned it (the owner is asked again by email)</option><option value="mistake">It was recorded by mistake</option></Choose>
                      <Text label="Details, for the record" name="note" />
                    </Panel>
                  )}
                  {money && c.status === 'requested' && <ActionForm action={cancelContributionAction.bind(null, slug)} submit="Cancel" variant="ghost" hidden={{ id: c.id }} />}
                </div></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </Page>
  );
}
