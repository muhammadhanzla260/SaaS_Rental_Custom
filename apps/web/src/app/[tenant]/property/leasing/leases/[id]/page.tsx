import Link from 'next/link';
import { notFound } from 'next/navigation';
import { OrgError } from '@rental/db';
import { leaseSigning, leasingLease, listDocuments, moveInChecklist } from '@rental/property/server';
import { Card, CardHeader, Notice, PageTitle, Pill } from '@/components/kit/core';
import { completeMoveInAction, moveInItemAction, paperSignatureAction, sendForSignatureAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../../../action-form';
import { UploadDocument } from '../../../documents-table';
import { Panel } from '../../../panel';
import { Choose, Page, Table, Text, usd } from '../../../ui';

export const metadata = { title: 'New lease' };

const SIGN: Record<string, ['warning' | 'success' | 'neutral', string]> = { sent: ['warning', 'Waiting for the tenant'], signed: ['success', 'Signed'], void: ['neutral', 'Replaced'] };

export default async function LeasingLeasePage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const ctx = await pageContext(slug, 'property.view');
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const lease = await leasingLease(db, ctx.tenant.id, id).catch((e) => { if (e instanceof OrgError) notFound(); throw e; });
  const [signing, docs, checklist] = await Promise.all([
    leaseSigning(db, ctx.tenant.id, id), listDocuments(db, ctx.tenant.id, { subjectType: 'lease', subjectId: id }), moveInChecklist(db, ctx.tenant.id, id),
  ]);
  const manage = ctx.can('property.manage');
  const signed = signing.some((s) => s.status === 'signed');
  const waiting = signing.find((s) => s.status === 'sent');
  const leaseDocs = docs.filter((d) => !d.title.startsWith('Signature certificate'));
  const done = !!checklist.completedAt;
  const allDone = [...checklist.auto, ...checklist.items].every((i) => i.done);

  return (
    <Page>
      <p className="text-sm"><Link href={`/${slug}/property/leasing`} className="text-accent-text hover:underline">← Back to Leasing</Link></p>
      <PageTitle title={`${lease.tenant} · ${lease.number}`} sub={`${lease.property} · ${lease.unit} · from ${lease.starts}${lease.ends ? ` to ${lease.ends}` : ', month to month'} · ${usd(Number(lease.rent))} a month`}
        actions={done ? <Pill tone="success">Moved in</Pill> : undefined} />

      <Card className="p-5" data-testid="lease-signing">
        <CardHeader title="1. Sign the lease" sub="Upload the lease, then send it to the tenant to sign online, or record that it was signed on paper." />
        {signing.length > 0 && (
          <div className="mt-3">
            <Table head={['Document', 'How', 'Status', 'When']} fit>
              {signing.map((s) => (
                <tr key={s.id} data-testid="signing-row">
                  <td>{s.title}</td>
                  <td>{s.provider === 'paper' ? 'On paper' : s.provider === 'test' ? 'Online (test)' : 'Online'}</td>
                  <td><Pill tone={SIGN[s.status]![0]}>{SIGN[s.status]![1]}</Pill>{s.signer_name && <span className="block text-xs text-fg-3">{s.signer_name}</span>}{s.note && <span className="block text-xs text-fg-3">{s.note}</span>}</td>
                  <td className="whitespace-nowrap text-xs">{s.signed_at ?? `sent ${s.sent_at}`}</td>
                </tr>
              ))}
            </Table>
          </div>
        )}
        {manage && !signed && (
          <div className="mt-3 flex flex-col gap-3">
            {waiting && <Notice kind="info">Sent. The tenant has a private link by email. Sending again replaces the old link.</Notice>}
            <div className="flex flex-wrap gap-2">
              <UploadDocument slug={slug} subject={{ type: 'lease', id, name: lease.number }} label="Upload the lease" defaultKind="lease" variant={leaseDocs.length ? 'secondary' : 'primary'} />
              {leaseDocs.length > 0 && (
                <>
                  <Panel label={waiting ? 'Send again' : 'Send to sign'} title="Send the lease to sign" sub="The tenant gets an email with a private link. They tick each lease disclosure and type their name." action={sendForSignatureAction.bind(null, slug)} submit="Send" hidden={{ leaseId: id }} testId="send-for-signature" plus={false}>
                    <Choose label="Document" name="documentId">{leaseDocs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</Choose>
                  </Panel>
                  <Panel label="Signed on paper" title="Record a paper signature" sub="The lease disclosures count as given on paper." action={paperSignatureAction.bind(null, slug)} submit="Record" hidden={{ leaseId: id }} variant="secondary" plus={false}>
                    <Choose label="Document" name="documentId">{leaseDocs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</Choose>
                    <Text label="Note" name="note" hint="Who signed, when, and where the paper copy is" />
                  </Panel>
                </>
              )}
            </div>
          </div>
        )}
      </Card>

      <Card className="p-5" data-testid="move-in">
        <CardHeader title="2. Move-in checklist" sub={done ? `Completed ${checklist.completedAt!.slice(0, 10)}.` : 'The first four are checked from the records. Tick the rest as you go. You can change the list in Settings.'} />
        <ul className="mt-3 flex flex-col gap-2 text-sm">
          {checklist.auto.map((i) => (
            <li key={i.key} className="flex items-center gap-2" data-testid="movein-auto">
              <span aria-hidden="true">{i.done ? '✅' : '⬜'}</span><span className={i.done ? '' : 'font-semibold'}>{i.label}</span><span className="text-xs text-fg-3">automatic</span>
            </li>
          ))}
          {checklist.items.map((i) => (
            <li key={i.key} className="flex flex-wrap items-center gap-2" data-testid="movein-item">
              <span aria-hidden="true">{i.done ? '✅' : '⬜'}</span><span className={i.done ? '' : 'font-semibold'}>{i.label}</span>
              {i.note && <span className="text-xs text-fg-3">{i.note}</span>}
              {manage && !done && <ActionForm action={moveInItemAction.bind(null, slug)} submit={i.done ? 'Untick' : 'Tick'} variant={i.done ? 'ghost' : 'secondary'} hidden={{ leaseId: id, key: i.key, done: String(!i.done) }} testId={`tick-${i.key}`} />}
            </li>
          ))}
        </ul>
        {manage && !done && (
          <div className="mt-4">
            <ActionForm action={completeMoveInAction.bind(null, slug)} submit="Complete move-in" variant={allDone ? 'primary' : 'secondary'} hidden={{ leaseId: id }} testId="complete-move-in" />
          </div>
        )}
      </Card>
      <p className="text-sm"><Link href={`/${slug}/property/leases`} className="text-accent-text hover:underline">Charges, payments and documents for this lease are on the Leases page.</Link></p>
    </Page>
  );
}
