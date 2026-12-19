import Link from 'next/link';
import { notFound } from 'next/navigation';
import { P } from '@rental/property';
import { getChecklist, listDocuments, listingPlan, workspaceSettings } from '@rental/property/server';
import { Card, CardHeader, PageTitle, Pill } from '@rental/ui';
import { approveChecklistAction, tickChecklistAction } from '@/server/actions/operations';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../../action-form';
import { Panel } from '../../panel';
import { Choose, Page, Text, usd } from '../../ui';
import { FilePick } from '../../file-pick';

export const metadata = { title: 'Checklist' };

export default async function ChecklistPage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const ctx = await pageContext(slug, 'property.view');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const c = await getChecklist(db, ctx.tenant.id, id).catch(() => null);
  if (!c) notFound();
  const [docs, settings] = await Promise.all([listDocuments(db, ctx.tenant.id, { propertyId: c.property_id }), workspaceSettings(db, ctx.tenant.id)]);
  const manage = ctx.can('property.manage') && c.status === 'open';
  const approve = ctx.can('property.approve') && c.status === 'open';
  const turnover = c.kind === 'turnover';
  const plan = approve && c.ready ? await listingPlan(db, ctx.tenant.id, id) : null;
  // QA AM-G-23: say plainly when this person cannot approve, and why, instead of showing a button that refuses.
  const workedOnIt = settings[P.complianceSecondPerson.key] !== false && (c.created_by === ctx.user.id || c.items.some((i) => i.by === ctx.user.id));
  const docTitle = (docId: string | null | undefined) => docs.find((d) => d.id === docId)?.title ?? (docId ? 'Document' : null);

  return (
    <Page>
      <Link href={`/${slug}/onboarding`} className="text-sm font-semibold text-accent-text hover:underline">← Onboarding and turnover</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageTitle title={c.title} sub={turnover ? 'Every step done, then a second person approves it to re-list.' : 'Every step done, then a second person approves the property for marketing.'} />
        <Pill tone={c.status === 'approved' ? 'success' : c.ready ? 'info' : 'warning'}>{c.status === 'approved' ? `Approved ${c.approved_at?.slice(0, 10)}` : c.ready ? 'Ready to approve' : 'In progress'}</Pill>
      </div>
      {!turnover && c.leadId && <p className="text-sm">Comps, proposal and IABS are on the <Link href={`/${slug}/owner-leads/${c.leadId}`} className="text-accent-text hover:underline">owner lead</Link>.</p>}

      <Card className="p-0" data-testid="checklist-items">
        <ol className="flex flex-col">
          {c.items.map((i, n) => (
            <li key={i.key} className="flex flex-col gap-2 border-b border-subtle p-4 text-sm last:border-0 md:flex-row md:items-start md:justify-between" data-testid={`item-${i.key}`}>
              <div className="flex gap-3">
                <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${i.done || i.na ? 'bg-success/15 text-success' : 'bg-surface-2 text-fg-3'}`}>{i.done || i.na ? '✓' : n + 1}</span>
                <div className="flex flex-col gap-1">
                  <span className="font-semibold">{i.label}{i.na && <span className="ms-2 font-normal text-fg-3">(not needed)</span>}</span>
                  {i.hint && !i.done && <span className="text-xs text-fg-3">{i.hint}</span>}
                  {i.detail && <span className="text-xs text-fg-2">{i.detail}</span>}
                  {i.note && !i.detail && <span className="text-xs text-fg-2">{i.note}</span>}
                  {i.documentId && <a href={`/${slug}/documents/${i.documentId}`} className="text-xs text-accent-text hover:underline">{docTitle(i.documentId)}</a>}
                  {i.at && !i.auto && <span className="text-xs text-fg-3">{new Date(i.at).toLocaleString(ctx.tenant.locale, { timeZone: ctx.tenant.timezone, dateStyle: 'medium', timeStyle: 'short' })}</span>}
                  {i.auto && !i.done && <span className="text-xs text-fg-3">Ticks itself when the record exists.</span>}
                </div>
              </div>
              {manage && (
                <div className="flex flex-wrap gap-2">
                  {!i.auto && !i.done && (
                    <Panel label="Done" title={i.label} sub={i.needsDoc ? 'Attach the proof: pick a document already on the property, or upload it now.' : 'Add a note if useful.'} action={tickChecklistAction.bind(null, slug)} submit="Mark done" hidden={{ id, key: i.key, mode: 'done', label: i.label, kind: i.key }} variant="secondary" plus={false} testId={`tick-${i.key}`}>
                      <Text label="Note" name="note" required={false} />
                      {i.needsDoc && (
                        <>
                          <Choose label="Document already on file" name="documentId" defaultValue=""><option value="">None</option>{docs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</Choose>
                          <FilePick name="file" label="Or upload it" button="Upload the document" accept="application/pdf,image/*" />
                        </>
                      )}
                    </Panel>
                  )}
                  {i.allowNa && !i.done && (
                    <Panel label="Not needed" title={`Not needed: ${i.label}`} sub="Say why, for the file." action={tickChecklistAction.bind(null, slug)} submit="Mark not needed" hidden={{ id, key: i.key, mode: 'na' }} variant="secondary" plus={false}>
                      <Text label="Why" name="note" />
                    </Panel>
                  )}
                  {(i.done || i.na) && (!i.auto || i.na) && <ActionForm action={tickChecklistAction.bind(null, slug)} submit="Undo" variant="ghost" hidden={{ id, key: i.key, mode: 'undo' }} />}
                </div>
              )}
            </li>
          ))}
        </ol>
      </Card>

      {approve && (
        <Card className="flex flex-wrap items-center justify-between gap-3 p-5" data-testid="checklist-approve">
          <CardHeader title={turnover ? 'Approve to re-list' : 'Approve for marketing'} sub="Someone other than the person who did the checklist. Once approved it cannot change." />
          {c.ready && workedOnIt
            ? <p className="max-w-md text-sm font-semibold text-fg-2" data-testid="approve-someone-else">You started this checklist or ticked a step, so someone else approves it. A small team can turn off "A different person approves" in Property settings.</p>
            : c.ready
            ? <ActionForm action={approveChecklistAction.bind(null, slug)} submit={plan?.list ? 'Approve and list the home' : 'Approve'} hidden={{ id }} testId="approve-checklist" className="flex flex-col items-start gap-3">
                {plan?.list && plan.ownerPhotos.length > 0 && <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="ownerPhotos" defaultChecked className="mt-1" /> <span>Use the {plan.ownerPhotos.length} photo{plan.ownerPhotos.length === 1 ? '' : 's'} the owner sent. They become public.</span></label>}
              </ActionForm>
            : <p className="text-sm font-semibold text-fg-2">{c.items.filter((i) => !i.done && !i.na).length} step(s) left before it can be approved.</p>}
          {plan && <p className="w-full rounded-lg bg-surface-2 p-3 text-sm" data-testid="listing-plan">{plan.list
            ? <>Approving puts this home live on your rentals page: <span className="font-semibold">{plan.headline}</span>, {usd(plan.rent)} a month, deposit {usd(plan.deposit)}. You can edit it on Leasing.</>
            : plan.why}</p>}
        </Card>
      )}
    </Page>
  );
}
