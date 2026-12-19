import Link from 'next/link';
import { P } from '@rental/property';
import { listMoneyProblems, listOwnerFees, listOwners, listPayoutBatches, listProperties, portalStates, trustSummary, workspaceSettings } from '@rental/property/server';
import { Card, CardHeader, EmptyState, Notice, PageTitle, Pill } from '@rental/ui';
import {
  addBankAction, addOwnerFeeAction, collectOwnerFeesAction, waiveOwnerFeeAction, approveBatchAction, markSentAction, prepareBatchAction, repayFeesAction, transferFeesAction, verifyBankAction, verifyPhoneAction, voidBatchAction,
} from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { CameBack } from '../came-back';
import { Invite } from '../invite-owner';
import { Panel } from '../panel';
import { Step, Steps } from '../steps';
import { Choose, Page, Table, Text, usd } from '../ui';

export const metadata = { title: 'Owner payouts' };

export default async function PayoutsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [trust, batches, owners, settings, portal, fees, properties, problems] = await Promise.all([
    trustSummary(db, ctx.tenant.id), listPayoutBatches(db, ctx.tenant.id), listOwners(db, ctx.tenant.id), workspaceSettings(db, ctx.tenant.id), portalStates(db, ctx.tenant.id, 'owner'),
    listOwnerFees(db, ctx.tenant.id), listProperties(db, ctx.tenant.id), listMoneyProblems(db, ctx.tenant.id),
  ]);
  const money = ctx.can('property.money');
  const approver = ctx.can('property.approve');
  const when = (v: string) => new Date(v).toLocaleString(ctx.tenant.locale, { timeZone: ctx.tenant.timezone, dateStyle: 'medium', timeStyle: 'short' });
  const waiting = batches.find((b) => b.status === 'prepared');
  const unsent = batches.find((b) => b.status === 'approved');

  return (
    <Page>
      <PageTitle title="Owner payouts" sub={`Owners are normally paid on day ${settings[P.payoutDay.key] as number} of the month.`} />
      {!trust.ready && <Notice kind="warning">To pay owners, first <Link href={`/${slug}`} className="font-semibold underline">set up your bank accounts</Link>.</Notice>}

      {problems.length > 0 && (
        <Card data-testid="money-problems">
          <CardHeader title="Money problems" sub="Owners with a problem are left out of payouts until it is fixed. Each problem closes on its own once the balance is back at zero." />
          <ul className="mt-3 space-y-3">
            {problems.map((p) => (
              <li key={p.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-danger/40 bg-danger-bg p-3 text-sm">
                <div>
                  <p className="font-semibold">{usd(p.amount)}{p.owner ? ` · ${p.owner}` : ''}{p.property ? ` · ${p.property}` : ''}</p>
                  <p className="text-fg-3">{p.what} Since {p.openedAt}.</p>
                </div>
                {p.kind === 'fee_owed_to_trust' && money && <ActionForm action={repayFeesAction.bind(null, slug)} submit="Record repayment from operating" variant="secondary" testId="repay-fees-form" />}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {trust.ready && (
        <Steps>
          <Step n={1} title="Move your fees" text={trust.feesDue < 0 ? `Your company owes the trust account ${usd(-trust.feesDue)} (see Money problems).` : `Your cleared fees go to your operating account. ${usd(trust.feesDue)} is still in trust.`} done={trust.feesDue === 0}>
            {money && <ActionForm action={transferFeesAction.bind(null, slug)} submit="Move cleared fees to operating" variant="secondary" testId="fees-form" />}
          </Step>
          <Step n={2} title="Prepare the payout" text="Each owner's cleared balance, less their repair reserve. Last month must be closed under Month end first.">
            {money && !waiting && <ActionForm action={prepareBatchAction.bind(null, slug)} submit="Prepare payout batch" testId="prepare-form" />}
          </Step>
          <Step n={3} title="A second person approves" text={waiting ? (waiting.preparedBy === ctx.user.id ? 'Waiting for someone else to approve what you prepared.' : 'A batch is waiting for your approval below.') : 'Nothing waiting.'} />
          <Step n={4} title="Send the money at your bank" text={unsent ? 'Pay the approved amounts at your bank, then mark the batch sent below.' : 'Nothing to send.'} />
        </Steps>
      )}

      <Card className="p-0">
        <div className="p-5 pb-2"><CardHeader title="Payout batches" /></div>
        {batches.length === 0 ? <EmptyState title="No payouts yet" sub="Money can be paid once it has cleared." /> : (
          <Table head={['Prepared', 'By', 'Paid to', 'Total', 'Status', '']}>
            {batches.map((b) => (
              <tr key={b.id}>
                <td>{b.preparedAt}</td><td>{b.preparedByName}</td>
                <td>{b.lines.map((l) => <span key={l.id} className="flex flex-wrap items-center gap-2 py-1">{l.owner} · {l.property} · {usd(l.amount)}{l.method === 'check' ? ' (check)' : ''}
                  {l.back ? <Pill tone="danger">Came back: pay it in the next batch</Pill> : approver && (b.status === 'approved' || b.status === 'sent') && <CameBack slug={slug} kind="payout" id={l.id} to={l.owner} amount={usd(l.amount)} />}</span>)}</td>
                <td className="mono font-semibold">{usd(b.total)}</td>
                <td><Pill tone={b.status === 'sent' ? 'success' : b.status === 'approved' ? 'info' : 'warning'}>{b.status === 'prepared' ? 'Waiting for approval' : b.status === 'approved' ? 'Approved, not sent' : 'Sent'}</Pill></td>
                <td>
                  <div className="flex flex-wrap justify-end gap-2">
                    {b.status === 'prepared' && approver && b.preparedBy !== ctx.user.id && <ActionForm action={approveBatchAction.bind(null, slug)} submit="Approve" hidden={{ id: b.id }} />}
                    {b.status === 'prepared' && money && <ActionForm action={voidBatchAction.bind(null, slug)} submit="Void" variant="ghost" hidden={{ id: b.id }} />}
                    {b.status === 'approved' && money && <ActionForm action={markSentAction.bind(null, slug)} submit="Mark sent" variant="secondary" hidden={{ id: b.id }} />}
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <div>
        <CardHeader title="Owners" sub="A bank account is used only after a second person confirms it by calling the owner on a phone number you already trust." />
        {owners.length === 0 && <Card className="mt-3 p-0"><EmptyState title="No owners yet" /></Card>}
        <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
          {owners.map((o) => {
            const verified = o.accountStatus === 'active';
            return (
              <Card key={o.partyId} className="flex flex-col gap-3 p-5" data-testid="owner-row">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-base font-bold">{o.name}</p>
                  <Pill tone={verified ? 'success' : o.accountId ? 'warning' : 'neutral'}>{verified ? 'Can be paid' : o.accountId ? 'Account to verify' : 'No bank account'}</Pill>
                </div>
                <dl className="grid grid-cols-2 gap-3 text-sm">
                  <div><dt className="text-fg-3">Bank account</dt><dd>{o.accountId ? `Ending ${o.last4}, ${verified ? `verified, usable from ${when(o.usableFrom!)}` : 'waiting for verification'}` : 'None yet'}</dd></div>
                  <div><dt className="text-fg-3">Trusted phone</dt><dd>{o.verifiedPhone ? `Phone ${o.verifiedPhone}` : 'None yet'}</dd></div>
                </dl>
                <div className="flex flex-wrap gap-2 border-t border-subtle pt-3">
                  {money && !o.verifiedPhone && (
                    <Panel label="Add trusted phone" title="Trusted phone number" sub="A number you already know belongs to this owner, from your own records." action={verifyPhoneAction.bind(null, slug)} submit="Save trusted phone" hidden={{ partyId: o.partyId }} variant="secondary">
                      <Text label="Phone number" name="phone" id={`phone-${o.partyId}`} type="tel" />
                    </Panel>
                  )}
                  {money && !o.accountId && (
                    <Panel label="Add bank account" title={`Bank account for ${o.name}`} sub="Where their payouts go. Another person confirms it before it is used." action={addBankAction.bind(null, slug)} submit="Save account" hidden={{ partyId: o.partyId }} variant="secondary">
                      <Text label="Name on the account" name="holderName" id={`holder-${o.partyId}`} defaultValue={o.name} />
                      <Text label="Routing number" name="routing" id={`routing-${o.partyId}`} inputMode="numeric" hint="9 digits" />
                      <Text label="Account number" name="account" id={`account-${o.partyId}`} inputMode="numeric" autoComplete="off" />
                      <Choose label="Account type" name="accountType" id={`type-${o.partyId}`}><option value="checking">Checking</option><option value="savings">Savings</option></Choose>
                    </Panel>
                  )}
                  {approver && o.accountStatus === 'pending_verification' && o.requestedBy !== ctx.user.id && (
                    <Panel label="Verify account" title="Confirm the bank account" sub={`Call ${o.name} on ${o.verifiedPhone ?? 'their trusted number'} and read back the last digits: ${o.last4}.`} action={verifyBankAction.bind(null, slug)} submit="Confirm it is correct" hidden={{ id: o.accountId! }} plus={false}>
                      <Text label="Who you spoke to, and when" name="note" id={`note-${o.partyId}`} />
                    </Panel>
                  )}
                </div>
                {ctx.can('property.manage') && <Invite slug={slug} kind="owner" partyId={o.partyId} state={portal.get(o.partyId) ?? null} />}
              </Card>
            );
          })}
        </div>
      </div>

      <Card className="p-0" id="owner-fees" data-testid="owner-fees">
        <div className="flex flex-wrap items-start justify-between gap-3 p-5 pb-2">
          <CardHeader title="Fees owners owe you" sub="Placement and renewal fees, and any you add. Each is taken from the owner's cleared money as soon as there is some, before the owner is paid." />
          {money && (
            <div className="flex flex-wrap gap-2">
              <ActionForm action={collectOwnerFeesAction.bind(null, slug)} submit="Take what is available now" variant="secondary" />
              {properties.length > 0 && (
                <Panel label="Add a fee" title="Add a fee for an owner" sub="For example an inspection or a key replacement the owner agreed to." action={addOwnerFeeAction.bind(null, slug)} submit="Save fee" testId="owner-fee-form" variant="secondary">
                  <Choose label="Property" name="propertyId">{properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Choose>
                  <Text label="What it is for" name="description" />
                  <Text label="Amount $" name="amount" inputMode="decimal" />
                </Panel>
              )}
            </div>
          )}
        </div>
        {fees.length === 0 ? <EmptyState title="No owner fees yet" sub="A placement fee is added when you add a new tenant." /> : (
          <Table head={['Added', 'Property', 'Fee', 'Amount', 'Taken so far', 'Status', '']}>
            {fees.map((x) => (
              <tr key={x.id}>
                <td className="mono">{x.createdAt}</td>
                <td>{x.property}</td>
                <td><span className="font-medium">{({ placement: 'Placement', renewal: 'Renewal', other: 'Other' })[x.kind]}</span><span className="block text-xs text-fg-3">{x.description}</span></td>
                <td className="mono">{usd(x.amount)}</td>
                <td className="mono">{usd(x.collected)}</td>
                <td><Pill tone={x.status === 'collected' ? 'success' : x.status === 'waived' ? 'neutral' : 'warning'}>{x.status === 'collected' ? 'Paid' : x.status === 'waived' ? 'Waived' : 'Owed'}</Pill></td>
                <td className="text-end">
                  {x.status === 'open' && approver && (
                    <Panel label="Waive" title="Waive the rest of this fee" sub={`${usd(Number(x.amount) - Number(x.collected))} is still owed. What was already taken stays taken.`} action={waiveOwnerFeeAction.bind(null, slug)} submit="Waive fee" hidden={{ id: x.id }} variant="secondary" plus={false}>
                      <Text label="Reason" name="reason" />
                    </Panel>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </Page>
  );
}
