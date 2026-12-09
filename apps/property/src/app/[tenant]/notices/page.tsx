import Link from 'next/link';
import { PROPERTY_MESSAGES as MESSAGE_TYPES, type PropertyMessageType as MessageType } from '@rental/property';
import { listNotices } from '@rental/property/server';
import { Card, EmptyState, PageTitle, Pill } from '@rental/ui';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { Page, Table } from '../ui';

export const metadata = { title: 'Notices' };

const STATUS = {
  queued: ['Waiting to send', 'info'], sending: ['Sending', 'info'], sent: ['Sent', 'success'], skipped: ['Not sent', 'neutral'], failed: ['Failed', 'danger'], cancelled: ['Cancelled', 'neutral'],
} as const;

export default async function NoticesPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const rows = await listNotices(db, ctx.tenant.id);
  const when = (v: string) => new Date(v).toLocaleString(ctx.tenant.locale, { timeZone: ctx.tenant.timezone, dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Page>
      <PageTitle title="Notices" sub="Every email and text sent to tenants, owners and approvers, and why any were not sent." />
      <p className="text-sm text-fg-2">
        Choose which notices go out in <Link href={`/${slug}/settings`} className="font-semibold text-accent-text hover:underline">Property settings</Link>.
        Change the wording in <Link href={`/${slug}/settings/messaging/templates?type=prop_rent_due`} className="font-semibold text-accent-text hover:underline">the templates</Link>.
        Your sending address and SMS provider are under Settings, Email &amp; SMS.
      </p>
      <Card className="p-0" data-testid="notices">
        {rows.length === 0 ? <EmptyState title="No notices yet" sub="They appear here as payments, payouts, statements and renewals happen." /> : (
          <Table head={['When', 'Notice', 'To', 'How', 'Status']}>
            {rows.map((r) => {
              const [label, tone] = STATUS[r.status as keyof typeof STATUS] ?? [r.status, 'neutral'];
              return (
                <tr key={r.id}>
                  <td className="whitespace-nowrap">{when(r.at)}</td>
                  <td><span className="font-medium">{MESSAGE_TYPES[r.type as MessageType]?.label ?? r.type}</span>{r.subject && <span className="block text-xs text-fg-3">{r.subject}</span>}</td>
                  <td>{r.name ?? '-'}<span className="block text-xs text-fg-3">{r.to ?? 'no address'}</span></td>
                  <td>{r.channel === 'sms' ? 'Text' : 'Email'}</td>
                  <td><Pill tone={tone}>{label}</Pill>{r.error && <span className="block text-xs text-fg-3">{r.error}</span>}</td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
    </Page>
  );
}
