import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CONDITIONS, getInspection, INSPECTION_KIND_LABELS, type InspectionKind } from '@rental/property/server';
import { Card, CardHeader, PageTitle, Pill } from '@/components/kit/core';
import { finalizeInspectionAction, inspectionPhotoAction, saveInspectionAction } from '@/server/actions/operations';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../../action-form';
import { Page, Text } from '../../ui';
import { FilePick } from '../../file-pick';

export const metadata = { title: 'Inspection' };
const LABEL: Record<string, string> = { new: 'New', good: 'Good', fair: 'Fair', poor: 'Poor', damaged: 'Damaged' };
const sel = 'h-10 rounded-md border border-line bg-surface px-2 text-sm';

export default async function InspectionPage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const ctx = await pageContext(slug, 'property.view');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const i = await getInspection(db, ctx.tenant.id, id);
  if (!i) notFound();
  const edit = ctx.can('property.manage') && i.status === 'draft';

  return (
    <Page>
      <Link href={`/${slug}/property/inspections`} className="text-sm font-semibold text-accent-text hover:underline">← Inspections</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageTitle title={`${INSPECTION_KIND_LABELS[i.kind as InspectionKind]} inspection`} sub={`${i.property}${i.unit ? ` · ${i.unit}` : ''}${i.tenant ? ` · ${i.tenant}` : ''} · ${i.inspectedOn}`} />
        <span className="flex gap-2">
          <Pill tone={i.status === 'final' ? 'success' : 'warning'}>{i.status === 'final' ? 'Final' : 'Draft'}</Pill>
          {i.leaseId && i.kind === 'move_out' && <Link href={`/${slug}/property/inspections/compare/${i.leaseId}`} className="text-sm text-accent-text hover:underline">Compare with move-in</Link>}
        </span>
      </div>

      {(() => {
        const body = (<>
        <Card className="p-0">
          <div className="p-5 pb-2"><CardHeader title="Condition by area" sub="Damaged or poor needs a note. Add photos below each area after saving." /></div>
          <ul className="flex flex-col">
            {i.areas.map((a, n) => (
              <li key={a.area} className="flex flex-col gap-2 border-t border-subtle p-4 text-sm md:flex-row md:items-center" data-testid="inspection-area">
                <span className="w-56 font-semibold">{a.area}</span>
                {edit ? (
                  <>
                    <select name={`area_${n}`} defaultValue={a.condition ?? ''} className={sel} aria-label={`${a.area} condition`}>
                      <option value="">Choose…</option>{CONDITIONS.map((c) => <option key={c} value={c}>{LABEL[c]}</option>)}
                    </select>
                    <input name={`areaNote_${n}`} defaultValue={a.note ?? ''} placeholder="Note" className={`${sel} flex-1`} aria-label={`${a.area} note`} />
                  </>
                ) : (
                  <span className="flex-1">{a.condition ? LABEL[a.condition] : '-'}{a.note ? ` · ${a.note}` : ''}</span>
                )}
                <span className="flex gap-2">{a.photoIds.map((p, k) => <a key={p} href={`/${slug}/property/documents/${p}`} className="text-xs text-accent-text hover:underline">Photo {k + 1}</a>)}</span>
              </li>
            ))}
          </ul>
          {edit && <div className="p-4"><Text label="Add an area" name="addArea" required={false} placeholder="e.g. Pool, Second bathroom" /></div>}
        </Card>

        <Card className="p-0">
          <div className="p-5 pb-2"><CardHeader title="Safety items" sub="Texas Property Code: security devices and smoke alarms. A No needs a note on what will be done." /></div>
          <ul className="flex flex-col">
            {i.safety.map((s, n) => (
              <li key={s.item} className="flex flex-col gap-2 border-t border-subtle p-4 text-sm md:flex-row md:items-center">
                <span className="flex-1 font-semibold">{s.item}</span>
                {edit ? (
                  <>
                    <select name={`safety_${n}`} defaultValue={s.ok === null ? '' : s.ok ? 'yes' : 'no'} className={sel} aria-label={s.item}>
                      <option value="">Choose…</option><option value="yes">Yes, works</option><option value="no">No</option>
                    </select>
                    <input name={`safetyNote_${n}`} defaultValue={s.note ?? ''} placeholder="Note" className={`${sel} md:w-64`} aria-label={`${s.item} note`} />
                  </>
                ) : <span>{s.ok === null ? '-' : s.ok ? 'Yes' : `No · ${s.note ?? ''}`}</span>}
              </li>
            ))}
          </ul>
        </Card>

        <Card className="grid gap-3 p-5 sm:grid-cols-4">
          {edit ? (
            <>
              <Text label="Electric meter" name="meter_electric" required={false} defaultValue={i.meters.electric} />
              <Text label="Water meter" name="meter_water" required={false} defaultValue={i.meters.water} />
              <Text label="Gas meter" name="meter_gas" required={false} defaultValue={i.meters.gas} />
              <Text label="Keys and remotes" name="keys" inputMode="numeric" required={false} defaultValue={i.keys ?? undefined} />
              <div className="sm:col-span-4"><Text label="Notes" name="notes" required={false} defaultValue={i.notes ?? ''} /></div>
            </>
          ) : (
            <p className="text-sm sm:col-span-4">Meters: {Object.entries(i.meters).map(([k, v]) => `${k} ${v}`).join(', ') || '-'} · Keys: {i.keys ?? '-'}{i.notes ? ` · ${i.notes}` : ''}</p>
          )}
        </Card>
        </>);
        return edit
          ? <ActionForm action={saveInspectionAction.bind(null, slug)} submit="Save inspection" hidden={{ id }} className="flex flex-col gap-5" testId="inspection-form">{body}</ActionForm>
          : <div className="flex flex-col gap-5">{body}</div>;
      })()}

      {edit && (
        <Card className="flex flex-col gap-3 p-5" data-testid="inspection-photos">
          <CardHeader title="Photos" sub="Pick the area, then the photo (up to 6 per area)." />
          <ActionForm action={inspectionPhotoAction.bind(null, slug)} submit="Add photo" variant="secondary" hidden={{ id }} reset className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-sm font-semibold">Area<select name="area" className={sel}>{i.areas.map((a) => <option key={a.area}>{a.area}</option>)}</select></label>
            <FilePick name="file" label="Photo" button="Take or choose a photo" accept="image/*,application/pdf" capture="environment" required photo />
          </ActionForm>
        </Card>
      )}

      {edit && (
        <Card className="flex flex-wrap items-center justify-between gap-3 p-5">
          <CardHeader title="Mark final" sub="Save first. Every area needs a condition and every safety item an answer." />
          <ActionForm action={finalizeInspectionAction.bind(null, slug)} submit="Mark final" hidden={{ id }} confirm="A final inspection cannot be changed. Mark it final?" testId="finalize-inspection" />
        </Card>
      )}
    </Page>
  );
}
