'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, useTransition } from 'react';
import { Camera, Plus, Trash2 } from 'lucide-react';
import { wallTimeToUtc } from '@rental/core';
import { parseMajor } from '@rental/kernel';
import { AffixInput, Button, Card, CardHeader, Checkbox, Field, Input, Notice, Select, Textarea, useToast } from '@/components/kit';
import { previewReturnAction, returnCarAction, type ReturnPreview } from '@/server/actions/handover';

type Damage = { zone: string; kind: string; note: string; amount: string; photo: File | null };
const FUEL = ['E', '1/8', '1/4', '3/8', '1/2', '5/8', '3/4', '7/8', 'F'];
const ANGLE_LABEL: Record<string, string> = { front: 'Front', back: 'Back', left: 'Left side', right: 'Right side', interior: 'Interior', dashboard: 'Dashboard (km and fuel)' };

export function ReturnForm({ slug, reservationId, kmOut, fuelOut, damageOut, angles, zones, kinds, timezone, currency }: {
  slug: string; reservationId: string; kmOut: number; fuelOut: number; damageOut: string[]; angles: string[]; zones: string[]; kinds: string[]; timezone: string; currency: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  // Damage amounts in the booking currency's minor units (OMR has three decimals).
  const minorOf = (txt: string) => { try { return txt.trim() ? parseMajor(txt.replace(/,/g, ''), currency, 'half-up').amount : 0; } catch { return 0; } };
  const clientRef = useMemo(() => `rt-${crypto.randomUUID()}`, []);
  const [km, setKm] = useState(String(kmOut));
  const [fuel, setFuel] = useState<number | null>(null);
  const [earlier, setEarlier] = useState(false);
  const [day, setDay] = useState('');
  const [time, setTime] = useState('');
  const [photos, setPhotos] = useState<Record<string, File | null>>({});
  const [damage, setDamage] = useState<Damage[]>([]);
  const [notes, setNotes] = useState('');
  const [preview, setPreview] = useState<ReturnPreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const payload = () => ({
    reservationId, odometerKm: Number(km), fuelEighths: fuel ?? 0, clientRef, notes,
    returnedAt: earlier && day && time ? wallTimeToUtc(day, time, timezone).toISOString() : undefined,
    damage: damage.map((d, i) => ({ zone: d.zone, kind: d.kind, note: d.note || null, amount: minorOf(d.amount), photoIndex: d.photo ? damage.slice(0, i).filter((x) => x.photo).length : undefined })),
  });

  // The charges, as entered so far (records nothing).
  useEffect(() => {
    if (!km || fuel === null) return;
    const t = setTimeout(async () => {
      const r = await previewReturnAction(slug, payload());
      if (r.ok) { setPreview(r.data!); setError(null); } else { setPreview(null); setError(r.error); }
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [km, fuel, earlier, day, time, JSON.stringify(damage.map((d) => [d.zone, d.kind, d.amount]))]);

  const submit = () =>
    start(async () => {
      const fd = new FormData();
      fd.set('data', JSON.stringify(payload()));
      for (const [angle, f] of Object.entries(photos)) if (f) fd.set(`photo_${angle}`, f);
      damage.filter((d) => d.photo).forEach((d, i) => fd.set(`damage_${i}`, d.photo!));
      const r = await returnCarAction(slug, fd);
      if (!r.ok) return toast(r.error, 'error');
      toast(r.message ?? 'Returned');
      router.push(`/${slug}/reservations/${reservationId}`);
    });

  return (
    <div className="flex flex-col gap-5" data-testid="return-form">
      <Card className="flex flex-col gap-4 p-5">
        <CardHeader title="1 · Kilometres and fuel" sub={`At hand-over: ${kmOut.toLocaleString()} km, fuel ${FUEL[fuelOut]}.`} />
        <Field label="Odometer (km)" htmlFor="rt-km"><Input id="rt-km" inputMode="numeric" mono value={km} onChange={(e) => setKm(e.target.value.replace(/[^0-9]/g, ''))} /></Field>
        <div>
          <p className="mb-1.5 text-[13px] font-semibold text-fg">Fuel</p>
          <div className="grid grid-cols-9 gap-1" role="radiogroup" aria-label="Fuel level" data-testid="fuel">
            {FUEL.map((f, i) => (
              <button key={f} type="button" role="radio" aria-checked={fuel === i} onClick={() => setFuel(i)}
                className={`rounded-[var(--radius-control)] border py-2 text-[12px] font-semibold ${fuel === i ? 'border-accent bg-accent text-on-accent' : 'border-subtle bg-surface text-fg-2'}`}>{f}</button>
            ))}
          </div>
        </div>
        <Checkbox checked={earlier} onChange={setEarlier}>The car came back earlier (key box, after hours)</Checkbox>
        {earlier && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Returned on" htmlFor="rt-day"><Input id="rt-day" type="date" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
            <Field label="At" htmlFor="rt-time"><Input id="rt-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
          </div>
        )}
      </Card>

      <Card className="flex flex-col gap-3 p-5">
        <CardHeader title="2 · Photos" sub="Same angles as at hand-over." />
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
        <CardHeader title="3 · New damage" sub={damageOut.length ? `Already there at hand-over: ${damageOut.join(', ')} (not charged).` : 'Nothing was noted at hand-over.'} />
        {damage.length === 0 && <p className="text-[13px] text-fg-2">No new damage.</p>}
        {damage.map((d, i) => (
          <div key={i} className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] bg-sunken/50 p-3 sm:grid-cols-[1fr_1fr_auto]" data-testid="damage-row">
            <Select aria-label="Where" value={d.zone} onChange={(e) => setDamage((ds) => ds.map((x, j) => (j === i ? { ...x, zone: e.target.value } : x)))}>{zones.map((z) => <option key={z} value={z}>{z}</option>)}</Select>
            <Select aria-label="What" value={d.kind} onChange={(e) => setDamage((ds) => ds.map((x, j) => (j === i ? { ...x, kind: e.target.value } : x)))}>{kinds.map((k) => <option key={k} value={k}>{k}</option>)}</Select>
            <button type="button" aria-label="Remove" className="justify-self-end text-fg-3 hover:text-danger-fg" onClick={() => setDamage((ds) => ds.filter((_, j) => j !== i))}><Trash2 className="size-4" /></button>
            <Input aria-label="Note" placeholder="Size, details" value={d.note} onChange={(e) => setDamage((ds) => ds.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} />
            <AffixInput aria-label="Charge" prefix={currency} inputMode="decimal" mono placeholder="0 = assess later" value={d.amount} onChange={(e) => setDamage((ds) => ds.map((x, j) => (j === i ? { ...x, amount: e.target.value.replace(/[^0-9.]/g, '') } : x)))} />
            <label className="flex cursor-pointer items-center gap-1 text-[12px] font-semibold text-accent-text">
              <Camera className="size-4" aria-hidden /> {d.photo ? 'Photo ✓' : 'Photo'}
              <input type="file" accept="image/*" capture="environment" className="sr-only" aria-label="Damage photo" onChange={(e) => setDamage((ds) => ds.map((x, j) => (j === i ? { ...x, photo: e.target.files?.[0] ?? null } : x)))} />
            </label>
          </div>
        ))}
        <Button variant="ghost" size="sm" icon={<Plus className="size-4" />} className="self-start" onClick={() => setDamage((ds) => [...ds, { zone: zones[0]!, kind: kinds[0]!, note: '', amount: '', photo: null }])}>Add damage</Button>
        <Textarea aria-label="Notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes (cleanliness, items left in the car…)" />
      </Card>

      <Card className="flex flex-col gap-2 p-5" data-testid="return-preview">
        <CardHeader title="Charges" sub="Worked out from the terms locked at confirm and the hand-over record." />
        {error && <Notice kind="danger">{error}</Notice>}
        {!preview && !error && <p className="text-[13px] text-fg-2">Enter the km and fuel to see the charges.</p>}
        {preview && (
          <>
            <p className="text-[13px] text-fg-2">{preview.driven.toLocaleString()} km driven{preview.included != null ? ` of ${preview.included.toLocaleString()} km included` : ' (unlimited)'}{preview.minutesLate ? ` · ${Math.round(preview.minutesLate)} min late` : ''}</p>
            {preview.lines.length === 0 ? <p className="text-sm font-medium text-success-fg">No extra charges.</p> : (
              <ul className="flex flex-col gap-0.5 text-sm">
                {preview.lines.map((l, i) => <li key={i} className="flex justify-between gap-3"><span>{l.label}</span><span className="mono">{l.amount}</span></li>)}
                <li className="flex justify-between gap-3 border-t border-subtle pt-1 font-semibold"><span>Total</span><span className="mono" data-testid="return-total">{preview.total}</span></li>
              </ul>
            )}
          </>
        )}
      </Card>

      <Button size="lg" pending={pending} disabled={!km || fuel === null || !!error} onClick={submit}>Return car · close rental</Button>
    </div>
  );
}
