import { P } from '@rental/property';
import { listLeases, RENEWAL_BUCKETS, renewalAssignees, renewalBucket, renewalsDue, teamForAssignment, workspaceSettings } from '@rental/property/server';
import { Card, CardHeader, EmptyState, PageTitle, Pill } from '@/components/kit/core';
import { decideRenewalAction, offerRenewalAction, renewalAssigneeAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Panel } from '../panel';
import { Choose, Page, Table, Text, usd, dollars } from '../ui';

export const metadata = { title: 'Leases and renewals' };

const plusYear = (day: string) => `${Number(day.slice(0, 4)) + 1}${day.slice(4)}`;

export default async function LeasesPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [due, leases, s, team, assigned] = await Promise.all([renewalsDue(db, ctx.tenant.id), listLeases(db, ctx.tenant.id), workspaceSettings(db, ctx.tenant.id), teamForAssignment(db, ctx.tenant.id), renewalAssignees(db, ctx.tenant.id)]);
  const names = new Map(team.map((m) => [m.id, m.name]));
  const buckets = RENEWAL_BUCKETS.map((b) => ({ ...b, items: due.filter((r) => renewalBucket(r.daysLeft) === b.key) })).filter((b) => b.items.length);
  const manage = ctx.can('property.manage');
  const notice = s[P.renewalNoticeDays.key] as number;
  const fee = s[P.renewalFeeMinor.key] as number;

  return (
    <Page>
      <PageTitle title="Leases and renewals" sub={`Leases ending in the next ${notice} days appear here, so you can offer a renewal in good time.`} />

      <Card className="p-5" data-testid="renewals">
        <CardHeader title="Renewals to handle" sub={fee ? `Each accepted renewal charges the owner a ${usd(fee)} renewal fee (Property settings).` : 'No renewal fee is set (Property settings).'} />
        {due.length === 0 ? <p className="mt-4 text-sm text-fg-2">No leases are ending soon.</p> : (
          <div className="mt-4 flex flex-col gap-5">
          {buckets.map((b) => (
          <section key={b.key} data-testid={`renewal-bucket-${b.key}`}>
          <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-fg-3">{b.label} · {b.items.length}</h3>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {b.items.map((r) => (
              <div key={r.leaseId} className="flex flex-col gap-3 rounded-xl border border-subtle p-4" data-testid="renewal">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-bold">{r.tenant}</p>
                    <p className="text-sm text-fg-3">{r.property} · lease {r.number} · {usd(r.rent)} a month</p>
                  </div>
                  <Pill tone={r.daysLeft !== null && r.daysLeft < 0 ? 'danger' : r.offer ? 'info' : 'warning'}>
                    {r.daysLeft !== null && r.daysLeft < 0 ? `Ended ${-r.daysLeft} days ago` : `Ends in ${r.daysLeft} days`}
                  </Pill>
                </div>
                {r.offer ? (
                  <div className="rounded-lg bg-sunken p-3 text-sm">
                    <p>Offered: <strong>{usd(r.offer.rent)}</strong> a month from {r.offer.startsOn}{r.offer.endsOn ? ` to ${r.offer.endsOn}` : ', month to month'}.</p>
                    <p className={r.offer.lapsed ? 'text-danger' : 'text-fg-3'}>{r.offer.lapsed ? `Offer lapsed on ${r.offer.expiresOn}` : `Open until ${r.offer.expiresOn}`}</p>
                  </div>
                ) : <p className="text-sm text-fg-2">Lease ends {r.endsOn}. No offer made yet.</p>}
                <p className="text-xs text-fg-3" data-testid="renewal-assignee">{assigned.get(r.leaseId) ? `Handled by ${names.get(assigned.get(r.leaseId)!) ?? 'a former team member'}` : 'Nobody assigned'}</p>
                {manage && (
                  <ActionForm action={renewalAssigneeAction.bind(null, slug)} submit="Assign" variant="ghost" hidden={{ leaseId: r.leaseId }} className="flex flex-wrap items-end gap-2" testId="assign-renewal">
                    <Choose label="Who handles it" name="userId" defaultValue={assigned.get(r.leaseId) ?? ''}>
                      <option value="">Nobody</option>
                      {team.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                    </Choose>
                  </ActionForm>
                )}
                {manage && (
                  <div className="flex flex-wrap gap-2 border-t border-subtle pt-3">
                    {!r.offer && (
                      <Panel label="Offer renewal" title={`Renewal for ${r.tenant}`} sub={`The current lease ends ${r.endsOn}. The new term starts the day after unless you choose another date.`} action={offerRenewalAction.bind(null, slug)} submit="Save offer" testId="offer-form" hidden={{ leaseId: r.leaseId }} variant="secondary" plus={false}>
                        <Text label="New monthly rent $" name="rent" inputMode="decimal" defaultValue={dollars(r.rent)} />
                        <Text label="New term ends" name="endsOn" type="date" required={false} defaultValue={r.endsOn ? plusYear(r.endsOn) : undefined} />
                        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="monthly" /> Month to month instead (no end date)</label>
                        <Text label="Note for the file" name="note" required={false} />
                      </Panel>
                    )}
                    {r.offer && !r.offer.lapsed && (
                      <ActionForm action={decideRenewalAction.bind(null, slug)} submit="Tenant accepted" hidden={{ id: r.offer.id, decision: 'accepted' }} confirm="Record that the tenant accepted? The new rent applies from the new term and the owner is charged the renewal fee." />
                    )}
                    {r.offer && <ActionForm action={decideRenewalAction.bind(null, slug)} submit="Tenant declined" variant="secondary" hidden={{ id: r.offer.id, decision: 'declined' }} />}
                    {r.offer && <ActionForm action={decideRenewalAction.bind(null, slug)} submit="Withdraw offer" variant="secondary" hidden={{ id: r.offer.id, decision: 'withdrawn' }} />}
                  </div>
                )}
              </div>
            ))}
          </div>
          </section>
          ))}
          </div>
        )}
      </Card>

      <Card className="p-0">
        <div className="p-5 pb-2"><CardHeader title="All active leases" /></div>
        {leases.length === 0 ? <EmptyState title="No leases yet" sub="Add a tenant to a property to start a lease." /> : (
          <Table head={['Lease', 'Tenant', 'Property', 'Rent', 'Started', 'Ends']}>
            {leases.map((l) => (
              <tr key={l.id}>
                <td className="mono">{l.number}</td>
                <td className="font-medium">{l.tenant}</td>
                <td>{l.property}</td>
                <td className="mono">{usd(l.rent)}</td>
                <td className="mono">{l.startsOn}</td>
                <td className="mono">{l.endsOn ?? 'Month to month'}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </Page>
  );
}
