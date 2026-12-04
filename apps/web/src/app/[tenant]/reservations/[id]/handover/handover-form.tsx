'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState, useTransition } from 'react';
import { Camera, Plus, Trash2 } from 'lucide-react';
import { Button, Card, CardHeader, Field, Input, Notice, Select, Textarea, useToast } from '@/components/kit';
import { SignaturePad } from '@/components/signature-pad';
import { handOverAction } from '@/server/actions/handover';

type Car = { id: string; label: string; plate: string; odometerKm: number; atBranch: boolean; taken: boolean };
type Damage = { zone: string; kind: string; note: string; photo: File | null };

const FUEL = ['E', '1/8', '1/4', '3/8', '1/2', '5/8', '3/4', '7/8', 'F'];
const ANGLE_LABEL: Record<string, string> = { front: 'Front', back: 'Back', left: 'Left side', right: 'Right side', interior: 'Interior', dashboard: 'Dashboard (km and fuel)' };

export function HandoverForm({ slug, reservationId, cars, assigned, missing, canOverride, angles, zones, kinds, signer }: {
  slug: string; reservationId: string; cars: Car[]; assigned: string | null; missing: string[]; canOverride: boolean; angles: string[]; zones: string[]; kinds: string[]; signer: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  // One reference per visit: a double tap or a retry on a bad connection never hands over twice.
  const clientRef = useMemo(() => `ho-${crypto.randomUUID()}`, []);
  const first = cars.find((c) => c.id === assigned) ?? cars.find((c) => !c.taken && c.atBranch) ?? cars.find((c) => !c.taken);
  const [vehicleId, setVehicleId] = useState(first?.id ?? '');
  const car = cars.find((c) => c.id === vehicleId);
  const [km, setKm] = useState(String(first?.odometerKm ?? ''));
  const [fuel, setFuel] = useState<number | null>(null);
  const [photos, setPhotos] = useState<Record<string, File | null>>({});
  const [damage, setDamage] = useState<Damage[]>([]);
  const [notes, setNotes] = useState('');
  const [sig, setSig] = useState<string | null>(null);
  const [override, setOverride] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const blocked = missing.length > 0 && !(canOverride && override.trim().length >= 5);

  const submit = () =>
    start(async () => {
      const fd = new FormData();
      fd.set('data', JSON.stringify({
        reservationId, vehicleId, odometerKm: Number(km), fuelEighths: fuel ?? -1, notes, clientRef, override: missing.length ? override : undefined, signature: sig,
        damage: damage.map((d, i) => ({ zone: d.zone, kind: d.kind, note: d.note || null, photoIndex: d.photo ? damage.slice(0, i).filter((x) => x.photo).length : undefined })),
      }));
      for (const [angle, f] of Object.entries(photos)) if (f) fd.set(`photo_${angle}`, f);
      damage.filter((d) => d.photo).forEach((d, i) => fd.set(`damage_${i}`, d.photo!));
      const r = await handOverAction(slug, fd);
      if (!r.ok) {
        setErrors(r.fieldErrors ?? {});
        return toast(r.error, 'error');
      }
      toast(r.message ?? 'Handed over');
      router.push(`/${slug}/reservations/${reservationId}`);
    });

  return (
    <div className="flex flex-col gap-5" data-testid="handover-form">
      {missing.length > 0 && (
        <Notice kind={canOverride ? 'warning' : 'danger'}>
          Not ready: {missing.join(', ')}. {canOverride ? 'Finish them first, or let the car go out with a reason (recorded).' : 'Finish them first, or ask a manager.'}
        </Notice>
      )}

      <Card className="flex flex-col gap-3 p-5">
        <CardHeader title="1 · Car" sub={cars.length ? 'Cars in this class that are free for the booking.' : 'No car in this class is available.'} />
        <div className="flex flex-col gap-2" role="radiogroup" aria-label="Car">
          {cars.map((c) => (
            <label key={c.id} className={`flex items-center justify-between gap-3 rounded-[var(--radius-control)] border px-3 py-2.5 text-sm ${c.id === vehicleId ? 'border-accent bg-accent-soft/40' : 'border-subtle'} ${c.taken ? 'opacity-50' : 'cursor-pointer'}`}>
              <span className="flex items-center gap-2">
                <input type="radio" name="car" disabled={c.taken} checked={c.id === vehicleId} onChange={() => { setVehicleId(c.id); setKm(String(c.odometerKm)); }} />
                <span><span className="font-medium">{c.label}</span>{!c.atBranch && <span className="text-fg-3"> · at another branch</span>}</span>
              </span>
              <span className="mono text-[12px] text-fg-2">{c.taken ? 'booked' : `${c.odometerKm.toLocaleString()} km`}</span>
            </label>
          ))}
        </div>
      </Card>

      <Card className="flex flex-col gap-4 p-5">
        <CardHeader title="2 · Kilometres and fuel" sub="Read them off the dashboard together with the customer." />
        <Field label="Odometer (km)" htmlFor="ho-km" error={errors.odometerKm} hint={car ? `Last reading ${car.odometerKm.toLocaleString()} km` : undefined}>
          <Input id="ho-km" inputMode="numeric" mono value={km} invalid={!!errors.odometerKm} onChange={(e) => setKm(e.target.value.replace(/[^0-9]/g, ''))} />
        </Field>
        <div>
          <p className="mb-1.5 text-[13px] font-semibold text-fg">Fuel</p>
          <div className="grid grid-cols-9 gap-1" role="radiogroup" aria-label="Fuel level" data-testid="fuel">
            {FUEL.map((f, i) => (
              <button key={f} type="button" role="radio" aria-checked={fuel === i} onClick={() => setFuel(i)}
                className={`rounded-[var(--radius-control)] border py-2 text-[12px] font-semibold ${fuel === i ? 'border-accent bg-accent text-on-accent' : 'border-subtle bg-surface text-fg-2'}`}>
                {f}
              </button>
            ))}
          </div>
          {errors.fuelEighths && <p className="mt-1 text-[12px] text-danger-fg">{errors.fuelEighths}</p>}
        </div>
      </Card>

      <Card className="flex flex-col gap-3 p-5">
        <CardHeader title="3 · Photos" sub="One per side, the interior and the dashboard. They protect you and the customer." />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {angles.map((a) => (
            <label key={a} className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-[var(--radius-control)] border border-dashed p-3 text-center text-[12px] ${photos[a] ? 'border-success bg-success-bg/40 text-success-fg' : 'border-control text-fg-2'}`}>
              <Camera className="size-5" aria-hidden />
              {ANGLE_LABEL[a] ?? a}{photos[a] ? ' ✓' : ''}
              <input type="file" accept="image/*" capture="environment" className="sr-only" aria-label={`Photo: ${ANGLE_LABEL[a] ?? a}`} data-angle={a} onChange={(e) => setPhotos((p) => ({ ...p, [a]: e.target.files?.[0] ?? null }))} />
            </label>
          ))}
        </div>
      </Card>

      <Card className="flex flex-col gap-3 p-5">
        <CardHeader title="4 · Damage already on the car" sub="Anything you both see now, so it is not charged at return." />
        {damage.length === 0 && <p className="text-[13px] text-fg-2">No damage noted.</p>}
        {damage.map((d, i) => (
          <div key={i} className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] bg-sunken/50 p-3 sm:grid-cols-[1fr_1fr_auto]" data-testid="damage-row">
            <Select aria-label="Where" value={d.zone} onChange={(e) => setDamage((ds) => ds.map((x, j) => (j === i ? { ...x, zone: e.target.value } : x)))}>{zones.map((z) => <option key={z} value={z}>{z}</option>)}</Select>
            <Select aria-label="What" value={d.kind} onChange={(e) => setDamage((ds) => ds.map((x, j) => (j === i ? { ...x, kind: e.target.value } : x)))}>{kinds.map((k) => <option key={k} value={k}>{k}</option>)}</Select>
            <button type="button" aria-label="Remove" className="justify-self-end text-fg-3 hover:text-danger-fg" onClick={() => setDamage((ds) => ds.filter((_, j) => j !== i))}><Trash2 className="size-4" /></button>
            <Input aria-label="Note" placeholder="Size, details" className="sm:col-span-2" value={d.note} onChange={(e) => setDamage((ds) => ds.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} />
            <label className="flex cursor-pointer items-center gap-1 text-[12px] font-semibold text-accent-text">
              <Camera className="size-4" aria-hidden /> {d.photo ? 'Photo ✓' : 'Photo'}
              <input type="file" accept="image/*" capture="environment" className="sr-only" aria-label="Damage photo" onChange={(e) => setDamage((ds) => ds.map((x, j) => (j === i ? { ...x, photo: e.target.files?.[0] ?? null } : x)))} />
            </label>
          </div>
        ))}
        <Button variant="ghost" size="sm" icon={<Plus className="size-4" />} className="self-start" onClick={() => setDamage((ds) => [...ds, { zone: zones[0]!, kind: kinds[0]!, note: '', photo: null }])}>Add damage</Button>
      </Card>

      <Card className="flex flex-col gap-3 p-5">
        <CardHeader title="5 · Notes and the customer’s OK" sub="Optional: the customer signs that the record above is right." />
        <Textarea aria-label="Notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Child seat fitted, Salik tag checked…" />
        <SignaturePad onChange={setSig} label={`${signer || 'Customer'} signs here (optional)`} />
      </Card>

      {missing.length > 0 && canOverride && (
        <Field label="Reason to hand over now" htmlFor="ho-override" error={errors.override} hint="Recorded with the hand-over and in the audit log.">
          <Textarea id="ho-override" rows={2} value={override} onChange={(e) => setOverride(e.target.value)} placeholder="Corporate account, invoiced monthly" />
        </Field>
      )}

      <Button size="lg" pending={pending} disabled={!vehicleId || fuel === null || !km || blocked} onClick={submit}>Hand over · start rental</Button>
    </div>
  );
}
