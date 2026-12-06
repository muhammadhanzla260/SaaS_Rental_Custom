import Link from 'next/link';
import { listComplianceReviews, REVIEW_KIND_LABELS, type ReviewRow } from '@rental/property/server';
import { Card, CardHeader, EmptyState, Notice, PageTitle, Pill } from '@/components/kit/core';
import { addComplianceReviewAction, approveComplianceReviewAction, correctedAction, prepareComplianceReviewAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Panel } from '../panel';
import { Choose, Page, Text, today } from '../ui';

export const metadata = { title: 'Compliance calendar' };

function subjectLink(slug: string, r: ReviewRow) {
  if (r.subjectType === 'lease' && r.subjectId) return `/${slug}/property/leasing/leases/${r.subjectId}`;
  if (r.subjectType === 'listing') return `/${slug}/property/leasing`;
  return null;
}

function Review({ slug, r, me, manage, approve, secondPerson, todayIs }: { slug: string; r: ReviewRow; me: string; manage: boolean; approve: boolean; secondPerson: boolean; todayIs: string }) {
  const link = subjectLink(slug, r);
  const tone = r.status === 'approved' ? 'success' : r.overdue ? 'danger' : r.status === 'prepared' ? 'info' : 'warning';
  const label = r.status === 'approved' ? `Approved ${r.approvedAt}` : r.overdue ? `Overdue (due ${r.dueOn})` : r.status === 'prepared' ? 'Waiting for the broker' : `Due ${r.dueOn}`;
  const id = { id: r.id };
  return (
    <div className="flex flex-col gap-2 rounded-md border border-line p-4 text-sm" data-testid="review">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{r.title}</span>
        <Pill tone="neutral">{REVIEW_KIND_LABELS[r.kind]}</Pill>
        <Pill tone={tone}>{label}</Pill>
        {link && <Link href={link} className="text-accent-text hover:underline">Open</Link>}
      </div>
      {r.checklist.length > 0 && (
        <ul className="ml-1 flex flex-col gap-0.5">{r.checklist.map((c) => <li key={c.text} className={c.done ? '' : 'text-fg-3'}>{r.status === 'open' ? '○' : c.done ? '✓' : '✗'} {c.text}</li>)}</ul>
      )}
      {r.findings && <p><span className="font-medium">Findings: </span>{r.findings}</p>}
      {r.correctiveAction && <p><span className="font-medium">Corrective action: </span>{r.correctiveAction} (due {r.correctiveDueOn}){r.correctedOn ? ` · finished ${r.correctedOn}` : ''}</p>}
      {r.preparerName && <p className="text-xs text-fg-3">Prepared by {r.preparerName} on {r.preparedAt}{r.approverName && ` · approved by ${r.approverName} on ${r.approvedAt}`}</p>}
      <div className="flex flex-wrap gap-2">
        {manage && r.status !== 'approved' && (
          <Panel label={r.status === 'open' ? 'Prepare' : 'Prepare again'} title={r.title} sub="Tick what you checked. Anything not ticked needs a word under findings." action={prepareComplianceReviewAction.bind(null, slug)} submit="Save review" hidden={id} variant="secondary" plus={false} testId={`prepare-${r.kind}`}>
            <div className="flex flex-col gap-2">
              {r.checklist.map((c, i) => (
                <label key={c.text} className="flex items-start gap-2 text-sm"><input type="checkbox" name="done" value={i} defaultChecked={c.done} className="mt-1" /><span>{c.text}</span></label>
              ))}
            </div>
            <label className="flex flex-col gap-1 text-sm">Findings<textarea name="findings" rows={3} defaultValue={r.findings ?? ''} className="rounded-md border border-line p-2" /></label>
            <Text label="Corrective action" name="correctiveAction" required={false} defaultValue={r.correctiveAction ?? undefined} />
            <Text label="Corrective action due" name="correctiveDueOn" type="date" required={false} defaultValue={r.correctiveDueOn ?? undefined} />
          </Panel>
        )}
        {approve && r.status === 'prepared' && (secondPerson && r.preparer === me
          ? <span className="self-center text-xs text-fg-3">Another person approves what you prepared.</span>
          : <ActionForm action={approveComplianceReviewAction.bind(null, slug)} submit="Approve" hidden={id} testId={`approve-${r.kind}`} confirm="Approve this review? It becomes a fixed record." />)}
        {manage && r.status === 'approved' && r.correctiveAction && !r.correctedOn && (
          <Panel label="Correction finished" title="Corrective action finished" action={correctedAction.bind(null, slug)} submit="Save" hidden={id} variant="secondary" plus={false}>
            <Text label="Finished on" name="correctedOn" type="date" defaultValue={todayIs} />
          </Panel>
        )}
      </div>
    </div>
  );
}

export default async function CompliancePage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const { reviews, live, secondPerson } = await listComplianceReviews(db, ctx.tenant.id);
  const manage = ctx.can('property.manage');
  const approve = ctx.can('property.approve');
  const me = ctx.user.id;
  const todayIs = today(ctx.tenant.timezone);
  const open = reviews.filter((r) => r.status !== 'approved');
  const done = reviews.filter((r) => r.status === 'approved');
  const overdue = open.filter((r) => r.overdue).length;

  return (
    <Page>
      <PageTitle title="Compliance calendar" sub="One person prepares each review; the broker records approval, corrective actions and completion dates. Weekly, monthly and quarterly reviews appear by themselves." />
      {overdue > 0 ? <Notice kind="danger">{overdue} review{overdue === 1 ? ' is' : 's are'} overdue.</Notice> : <Notice kind="success">Nothing overdue.</Notice>}

      <Card className="p-5" data-testid="weekly-numbers">
        <CardHeader title="For the weekly review" sub="Live numbers from the books and the repair list." />
        <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <Link href={`/${slug}/property/rent/deposits`} className="text-accent-text hover:underline">Deposit check</Link>
          <Link href={`/${slug}/property/rent`} className="text-accent-text hover:underline">{live.pastDue} lease{live.pastDue === 1 ? '' : 's'} past due</Link>
          <Link href={`/${slug}/property/maintenance`} className="text-accent-text hover:underline">{live.emergencies} urgent repair{live.emergencies === 1 ? '' : 's'} open</Link>
          <Link href={`/${slug}/property/leases`} className="text-accent-text hover:underline">{live.noticeDates} lease{live.noticeDates === 1 ? '' : 's'} ending in 90 days</Link>
          <span>{live.complaints} complaint{live.complaints === 1 ? '' : 's'} open</span>
        </div>
      </Card>

      <div className="flex flex-wrap gap-2">
        {manage && (
          <Panel label="Add to the calendar" title="Add a review or deadline" sub="License and insurance renewals, CE, a complaint or a regulator request, anything with a date." action={addComplianceReviewAction.bind(null, slug)} submit="Add" testId="add-review">
            <Choose label="Kind" name="kind" defaultValue="renewal">
              <option value="renewal">License, insurance or filing renewal</option>
              <option value="complaint">Complaint or regulator request</option>
              <option value="other">Other</option>
            </Choose>
            <Text label="Title" name="title" placeholder="Broker license renewal" />
            <Text label="Due" name="dueOn" type="date" />
            <Text label="Notes" name="notes" required={false} />
          </Panel>
        )}
      </div>

      <Card className="flex flex-col gap-3 p-5" data-testid="open-reviews">
        <CardHeader title={`To do (${open.length})`} />
        {open.length === 0 ? <EmptyState title="Nothing to review" /> : open.map((r) => <Review key={r.id} slug={slug} r={r} me={me} manage={manage} approve={approve} secondPerson={secondPerson} todayIs={todayIs} />)}
      </Card>

      <Card className="flex flex-col gap-3 p-5">
        <CardHeader title="Approved lately" sub="The last 45 days, and any with a correction still open." />
        {done.length === 0 ? <EmptyState title="None yet" /> : done.map((r) => <Review key={r.id} slug={slug} r={r} me={me} manage={manage} approve={approve} secondPerson={secondPerson} todayIs={todayIs} />)}
      </Card>
    </Page>
  );
}
