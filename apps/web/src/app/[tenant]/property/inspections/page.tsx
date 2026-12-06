import Link from 'next/link';
import { INSPECTION_KIND_LABELS, inspectionTargets, listInspections, type InspectionKind } from '@rental/property/server';
import { Card, CardHeader, EmptyState, PageTitle, Pill } from '@/components/kit/core';
import { startInspectionAction } from '@/server/actions/operations';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { Panel } from '../panel';
import { Choose, Page, Table, Text, today } from '../ui';

export const metadata = { title: 'Inspections' };

export default async function InspectionsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [list, targets] = await Promise.all([listInspections(db, ctx.tenant.id), inspectionTargets(db, ctx.tenant.id)]);
  const manage = ctx.can('property.manage');

  return (
    <Page>
      <PageTitle title="Inspections" sub="Condition, photos, safety items, meters and keys: at onboarding, move-in, move-out and routine visits. A final inspection cannot change." />
      {manage && (
        <div className="flex flex-wrap gap-3">
          <Panel label="Start a property inspection" title="Onboarding or routine inspection" action={startInspectionAction.bind(null, slug)} submit="Start inspection" testId="start-inspection">
            <Choose label="Kind" name="kind" defaultValue="onboarding">{(['onboarding', 'routine'] as const).map((k) => <option key={k} value={k}>{INSPECTION_KIND_LABELS[k]}</option>)}</Choose>
            <Choose label="Home" name="unit">{targets.units.map((u) => <option key={u.unitId} value={`${u.propertyId}:${u.unitId}`}>{u.name}</option>)}</Choose>
            <Text label="Date" name="inspectedOn" type="date" defaultValue={today(ctx.tenant.timezone)} />
          </Panel>
          <Panel label="Start a move-in or move-out" title="Move-in or move-out inspection" sub="A move-out starts from the move-in's list of areas so the two can be compared." action={startInspectionAction.bind(null, slug)} submit="Start inspection" variant="secondary" testId="start-lease-inspection">
            <Choose label="Kind" name="kind" defaultValue="move_in">{(['move_in', 'move_out'] as const).map((k) => <option key={k} value={k}>{INSPECTION_KIND_LABELS[k]}</option>)}</Choose>
            <Choose label="Lease" name="leaseId">{targets.leases.map((l) => <option key={l.id} value={l.id}>{l.name}{l.status === 'ended' ? ' (ended)' : ''}</option>)}</Choose>
            <Text label="Date" name="inspectedOn" type="date" defaultValue={today(ctx.tenant.timezone)} />
          </Panel>
        </div>
      )}
      <Card className="p-0" data-testid="inspections">
        <div className="p-5 pb-2"><CardHeader title={`Inspections (${list.length})`} /></div>
        {list.length === 0 ? <EmptyState title="No inspections yet" /> : (
          <Table head={['Date', 'Kind', 'Home', 'Tenant', 'Status', '']}>
            {list.map((i) => (
              <tr key={i.id}>
                <td className="mono">{i.inspectedOn}</td>
                <td>{INSPECTION_KIND_LABELS[i.kind as InspectionKind]}</td>
                <td>{i.property}{i.unit ? ` · ${i.unit}` : ''}</td>
                <td>{i.tenant ?? '-'}</td>
                <td><Pill tone={i.status === 'final' ? 'success' : 'warning'}>{i.status === 'final' ? 'Final' : 'Draft'}</Pill></td>
                <td className="flex justify-end gap-3">
                  <Link href={`/${slug}/property/inspections/${i.id}`} className="text-accent-text hover:underline">Open</Link>
                  {i.leaseId && i.kind === 'move_out' && <Link href={`/${slug}/property/inspections/compare/${i.leaseId}`} className="text-accent-text hover:underline">Compare</Link>}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </Page>
  );
}
