import Link from 'next/link';
import { P } from '@rental/property';
import { listOwners, portalStates, listPayoutBatches, trustSummary, workspaceSettings } from '@rental/property/server';
import { Card, CardHeader, EmptyState, Notice, PageTitle, Pill } from '@/components/kit/core';
import {
  addBankAction, approveBatchAction, markSentAction, prepareBatchAction, transferFeesAction, verifyBankAction, verifyPhoneAction, voidBatchAction,
} from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Invite } from '../invite-owner';
import { Choose, formRow, Page, Table, Text, usd } from '../ui';

export const metadata = { title: 'Owner payouts' };

export default async function PayoutsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [trust, batches, owners, settings, portal] = await Promise.all([
    trustSummary(db, ctx.tenant.id), listPayoutBatches(db, ctx.tenant.id), listOwners(db, ctx.tenant.id), workspaceSettings(db, ctx.tenant.id), portalStates(db, ctx.tenant.id, 'owner'),
  ]);
  const money = ctx.can('property.money');
  const approver = ctx.can('property.approve');
  const when = (v: string) => new Date(v).toLocaleString(ctx.tenant.locale, { timeZone: ctx.tenant.timezone, dateStyle: 'medium', timeStyle: 'short' });

  return (
    <Page>
      <PageTitle title="Owner payouts" sub={`Owners are normally paid on day ${settings[P.payoutDay.key] as number} of the month. One person prepares, another approves.`} />
      {trust.ready
        ? <Notice>Last month must be approved under Month end before a batch can be approved.</Notice>
        : <Notice kind="warning">To pay owners, first <Link href={`/${slug}/property`} className="font-semibold underline">set up your bank accounts</Link>.</Notice>}
      {money && trust.ready && (
        <div className="flex flex-wrap gap-3">
          <ActionForm action={transferFeesAction.bind(null, slug)} submit="Move cleared fees to operating" variant="secondary" testId="fees-form" />
          <ActionForm action={prepareBatchAction.bind(null, slug)} submit="Prepare payout batch" testId="prepare-form" />
        </div>
      )}

      <Card className="p-0">
        {batches.length === 0 ? <EmptyState title="No payout batches yet" sub="Money can be paid once it has cleared." /> : (
          <Table head={['Prepared', 'By', 'Owners', 'Total', 'Status', '']}>
            {batches.map((b) => (
              <tr key={b.id}>
                <td>{b.preparedAt}</td><td>{b.preparedByName}</td><td>{b.lines.map((l) => <span key={`${l.owner}/${l.property}`} className="block">{l.owner} - {l.property} {usd(l.amount)}{l.method === 'check' ? ' (check)' : ''}</span>)}</td><td className="mono font-semibold">{usd(b.total)}</td>
                <td><Pill tone={b.status === 'sent' ? 'success' : b.status === 'approved' ? 'info' : 'warning'}>{b.status === 'prepared' ? 'Waiting for approval' : b.status}</Pill></td>
                <td>
                  <div className="flex flex-wrap gap-2">
                    {b.status === 'prepared' && approver && b.preparedBy !== ctx.user.id && <ActionForm action={approveBatchAction.bind(null, slug)} submit="Approve" hidden={{ id: b.id }} />}
                    {b.status === 'prepared' && money && <ActionForm action={voidBatchAction.bind(null, slug)} submit="Void" variant="ghost" hidden={{ id: b.id }} />}
                    {b.status === 'prepared' && b.preparedBy === ctx.user.id && <span className="text-xs text-fg-2">A second person approves</span>}
                    {b.status === 'approved' && money && <ActionForm action={markSentAction.bind(null, slug)} submit="Mark sent" variant="secondary" hidden={{ id: b.id }} />}
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-4">
        <CardHeader title="Owners: bank accounts and logins" sub="To verify: record the phone number you already trust, then a second person calls it and confirms the account." />
        {owners.length === 0 && <EmptyState title="No owners yet" />}
        {owners.map((o) => (
          <div key={o.partyId} className="mt-3 flex flex-col gap-2 border-t border-subtle pt-3" data-testid="owner-row">
            <p className="text-sm font-semibold">
              {o.name}
              <span className="ms-2 font-normal text-fg-2">
                {o.accountId ? `Account ending ${o.last4}: ${o.accountStatus === 'active' ? `verified, usable from ${when(o.usableFrom!)}` : 'waiting for verification'}` : 'No bank account'}
                {o.verifiedPhone ? ` · Phone ${o.verifiedPhone}` : ''}
              </span>
            </p>
            {ctx.can('property.manage') && <Invite slug={slug} kind="owner" partyId={o.partyId} state={portal.get(o.partyId) ?? null} />}
            {money && !o.verifiedPhone && (
              <ActionForm action={verifyPhoneAction.bind(null, slug)} submit="Save trusted phone" variant="secondary" hidden={{ partyId: o.partyId }} className={formRow}>
                <Text label="Trusted phone" name="phone" id={`phone-${o.partyId}`} type="tel" />
              </ActionForm>
            )}
            {money && !o.accountId && (
              <ActionForm action={addBankAction.bind(null, slug)} submit="Add account" variant="secondary" hidden={{ partyId: o.partyId }} className={formRow}>
                <Text label="Name on account" name="holderName" id={`holder-${o.partyId}`} defaultValue={o.name} />
                <Text label="Routing number" name="routing" id={`routing-${o.partyId}`} inputMode="numeric" />
                <Text label="Account number" name="account" id={`account-${o.partyId}`} inputMode="numeric" autoComplete="off" />
                <Choose label="Type" name="accountType" id={`type-${o.partyId}`}><option value="checking">Checking</option><option value="savings">Savings</option></Choose>
              </ActionForm>
            )}
            {approver && o.accountStatus === 'pending_verification' && o.requestedBy !== ctx.user.id && (
              <ActionForm action={verifyBankAction.bind(null, slug)} submit="Verify account" hidden={{ id: o.accountId! }} className={formRow}>
                <Text label="Who you spoke to" name="note" id={`note-${o.partyId}`} />
              </ActionForm>
            )}
          </div>
        ))}
      </Card>
    </Page>
  );
}
