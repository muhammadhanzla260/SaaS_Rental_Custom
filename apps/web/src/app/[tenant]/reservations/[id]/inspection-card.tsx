import { Card, CardHeader, Pill } from '@/components/kit';

export type InspectionView = {
  kind: 'handover' | 'return'; at: string; car: string; odometerKm: number; fuelEighths: number; notes: string | null; overrideReason: string | null;
  photos: { angle: string; url: string }[]; damage: { zone: string; kind: string; note: string | null; url: string | null; isNew: boolean }[];
};

const FUEL = ['empty', '1/8', '1/4', '3/8', 'half', '5/8', '3/4', '7/8', 'full'];

/** What was recorded at hand-over (and at return): evidence, read-only. */
export function InspectionCard({ view, locale, timezone }: { view: InspectionView; locale: string; timezone: string }) {
  const title = view.kind === 'handover' ? 'Hand-over' : 'Return';
  return (
    <Card className="flex flex-col gap-3 p-5" data-testid={`inspection-${view.kind}`}>
      <CardHeader title={title} sub={new Date(view.at).toLocaleString(locale, { timeZone: timezone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} />
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div><dt className="text-fg-3">Car</dt><dd className="font-medium">{view.car}</dd></div>
        <div><dt className="text-fg-3">Odometer</dt><dd className="mono">{view.odometerKm.toLocaleString()} km</dd></div>
        <div><dt className="text-fg-3">Fuel</dt><dd>{FUEL[view.fuelEighths] ?? `${view.fuelEighths}/8`}</dd></div>
        <div><dt className="text-fg-3">Damage</dt><dd>{view.damage.length ? `${view.damage.length} noted` : 'none'}</dd></div>
      </dl>
      {view.overrideReason && <p className="text-[13px]"><Pill tone="warning">Override</Pill> {view.overrideReason}</p>}
      {view.photos.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {view.photos.map((p) => (
            <li key={p.angle}>
              <a href={p.url} target="_blank" rel="noreferrer" className="block text-center text-[11px] text-fg-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.url} alt={p.angle} className="mb-1 size-20 rounded-[var(--radius-control)] border border-subtle object-cover" />
                {p.angle}
              </a>
            </li>
          ))}
        </ul>
      )}
      {view.damage.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm">
          {view.damage.map((d, i) => (
            <li key={i}>
              {d.isNew && <Pill tone="danger">New</Pill>} {d.zone} · {d.kind}{d.note ? ` · ${d.note}` : ''}
              {d.url && <> · <a href={d.url} target="_blank" rel="noreferrer" className="font-semibold text-accent-text hover:underline">photo</a></>}
            </li>
          ))}
        </ul>
      )}
      {view.notes && <p className="text-[13px] text-fg-2">{view.notes}</p>}
    </Card>
  );
}
