import Link from 'next/link';
import { listChecklists, listingStates, propertiesWithoutOnboarding } from '@rental/property/server';
import { Card, CardHeader, EmptyState, PageTitle, Pill } from '@rental/ui';
import { listApprovedHomeAction, startOnboardingAction } from '@/server/actions/operations';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Panel } from '../panel';
import { Choose, Page } from '../ui';

export const metadata = { title: 'Onboarding and turnover' };

export default async function OnboardingPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [{ rows: lists, approvedTotal, approvedShown }, fresh, states] = await Promise.all([listChecklists(db, ctx.tenant.id), propertiesWithoutOnboarding(db, ctx.tenant.id), listingStates(db, ctx.tenant.id)]);
  const manage = ctx.can('property.manage');
  const onboarding = lists.filter((c) => c.kind === 'owner_onboarding');
  const turnover = lists.filter((c) => c.kind === 'turnover');

  const Row = ({ c }: { c: (typeof lists)[number] }) => {
    const done = c.items.filter((i) => i.done || i.na).length;
    return (
      <li className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle py-3 text-sm last:border-0" data-testid="checklist-row">
        <div className="flex flex-col">
          <Link href={`/${slug}/onboarding/${c.id}`} className="font-semibold text-accent-text hover:underline">{c.subject}</Link>
          <span className="text-xs text-fg-3">Started {c.created_at.slice(0, 10)}{c.approved_at ? ` · approved ${c.approved_at.slice(0, 10)}` : ''}</span>
        </div>
        <span className="flex items-center gap-2">
          <span className="mono text-xs text-fg-3">{done}/{c.items.length}</span>
          <Pill tone={c.status === 'approved' ? 'success' : c.ready ? 'info' : 'warning'}>{c.status === 'approved' ? (c.kind === 'turnover' ? 'Approved to re-list' : 'Approved for marketing') : c.ready ? 'Ready to approve' : 'In progress'}</Pill>
          {c.status === 'approved' && c.kind === 'owner_onboarding' && (states[c.property_id] === 'live'
            ? <Link href={`/${slug}/leasing`} className="font-semibold text-accent-text hover:underline" data-testid="listed">Listed: see it</Link>
            : states[c.property_id] === 'free' && manage && <ActionForm action={listApprovedHomeAction.bind(null, slug)} submit="List this home" hidden={{ propertyId: c.property_id }} testId="list-home" confirm={`Put ${c.subject} live on your public rentals page?`} />)}
        </span>
      </li>
    );
  };

  return (
    <Page>
      <PageTitle title="Onboarding and turnover" sub="A new property is approved for marketing, and a home between tenants is approved to re-list, by a second person once every step is done. It is then listed by itself." />
      <Card className="p-5" data-testid="onboarding-list">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardHeader title={`Owner onboarding (${onboarding.length})`} sub="Comparable rents, proposal, IABS, ownership proof, agreement, reserve, inspection, existing tenant." />
          {manage && fresh.length > 0 && (
            <Panel label="Start onboarding" title="Start onboarding a property" sub="Add the property first on Properties. Comps, the proposal and IABS are recorded on the owner lead." action={startOnboardingAction.bind(null, slug)} submit="Start" testId="start-onboarding">
              <Choose label="Property" name="propertyId">{fresh.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Choose>
            </Panel>
          )}
        </div>
        {manage && fresh.length === 0 && <p className="mt-2 text-sm text-fg-3">Every property already has an onboarding. Add a new property on <Link href={`/${slug}/properties`} className="text-accent-text hover:underline">Properties</Link> (or sign an <Link href={`/${slug}/owner-leads`} className="text-accent-text hover:underline">owner lead</Link>), then start its onboarding here.</p>}
        {onboarding.length === 0 ? <EmptyState title="No onboarding yet" /> : <ul className="mt-2">{onboarding.map((c) => <Row key={c.id} c={c} />)}</ul>}
      </Card>
      <Card className="p-5" data-testid="turnover-list">
        <CardHeader title={`Turnover (${turnover.length})`} sub="Starts by itself when a tenant moves out. The home cannot be re-listed until it is approved." />
        {turnover.length === 0 ? <EmptyState title="No homes in turnover" /> : <ul className="mt-2">{turnover.map((c) => <Row key={c.id} c={c} />)}</ul>}
      </Card>
      {approvedTotal > approvedShown && <p className="text-sm text-fg-3">Showing every checklist still open and the latest {approvedShown} of {approvedTotal} approved ones.</p>}
      <p className="text-sm text-fg-3">Condition reports with photos are on <Link href={`/${slug}/inspections`} className="text-accent-text hover:underline">Inspections</Link>.</p>
    </Page>
  );
}
