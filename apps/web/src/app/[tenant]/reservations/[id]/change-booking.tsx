'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import { wallTimeToUtc } from '@rental/core';
import { Button, Drawer, Field, Input, Notice, Select, useToast } from '@/components/kit';
import { changeReservationAction, type ChangePreview } from '@/server/actions/cars';

type Opt = { id: string; label: string };
export type ChangeCurrent = {
  pickupDate: string; pickupTime: string; returnDate: string; returnTime: string; classId: string; pickupLocationId: string; returnLocationId: string;
  extras: Record<string, number>; protection: string;
};

/** Change dates, car class, branches, extras or protection, with the new price before saving. */
export function ChangeBooking({ slug, id, timezone, current, classes, locations, extras, protection, confirmed, onRent = false }: {
  slug: string; id: string; timezone: string; current: ChangeCurrent; classes: Opt[]; locations: Opt[]; extras: { code: string; label: string }[]; protection: { code: string; label: string }[]; confirmed: boolean;
  /** The car is out: only the return time and branch can move (an extension). */
  onRent?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [f, setF] = useState<ChangeCurrent>(current);
  const [preview, setPreview] = useState<ChangePreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const payload = () => ({
    pickupAt: wallTimeToUtc(f.pickupDate, f.pickupTime, timezone).toISOString(),
    returnAt: wallTimeToUtc(f.returnDate, f.returnTime, timezone).toISOString(),
    classId: f.classId,
    pickupLocationId: f.pickupLocationId,
    returnLocationId: f.returnLocationId,
    extras: Object.entries(f.extras).filter(([, n]) => n > 0).map(([code, quantity]) => ({ code, quantity })),
    protection: f.protection || null,
  });

  // Live preview while editing (prices the change and checks a car is free; saves nothing).
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(async () => {
      const r = await changeReservationAction(slug, id, payload(), true);
      if (r.ok) {
        setPreview(r.data!.preview);
        setError(null);
      } else {
        setPreview(null);
        setError(r.error);
      }
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, JSON.stringify(f)]);

  const set = <K extends keyof ChangeCurrent>(k: K, v: ChangeCurrent[K]) => setF((x) => ({ ...x, [k]: v }));
  const nothing = error === 'Nothing changed.';

  return (
    <>
      <Button variant="secondary" onClick={() => { setF(current); setPreview(null); setError(null); setOpen(true); }}>{onRent ? 'Extend' : 'Change booking'}</Button>
      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title={onRent ? 'Extend the rental' : 'Change booking'}
        sub={confirmed ? 'The new price is checked against today’s rules. An invoiced booking gets a credit note and a new tax invoice.' : 'The car stays held while you change it.'}
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              pending={pending}
              disabled={!preview || !!error}
              onClick={() =>
                start(async () => {
                  const r = await changeReservationAction(slug, id, payload(), false);
                  if (!r.ok) {
                    setError(r.error);
                    return toast(r.error, 'error');
                  }
                  setOpen(false);
                  toast(r.data?.approval ? `Sent for approval (${r.data.approval}). The booking changes once a manager approves.` : r.data?.invoice ? `Booking changed · new tax invoice ${r.data.invoice}` : 'Booking changed');
                  router.refresh();
                })
              }
            >
              {preview?.needsApproval ? 'Send for approval' : 'Save change'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4" data-testid="change-booking">
          {onRent && <p className="text-[13px] text-fg-2">The car is out. Move the return: the same car must be free for the extra time.</p>}
          <div className="grid grid-cols-2 gap-3">
            {!onRent && <Field label="Pick-up date" htmlFor="ch-pd"><Input id="ch-pd" type="date" value={f.pickupDate} onChange={(e) => set('pickupDate', e.target.value)} /></Field>}
            {!onRent && <Field label="Time" htmlFor="ch-pt"><Input id="ch-pt" type="time" value={f.pickupTime} onChange={(e) => set('pickupTime', e.target.value)} /></Field>}
            <Field label="Return date" htmlFor="ch-rd"><Input id="ch-rd" type="date" value={f.returnDate} onChange={(e) => set('returnDate', e.target.value)} /></Field>
            <Field label="Time" htmlFor="ch-rt"><Input id="ch-rt" type="time" value={f.returnTime} onChange={(e) => set('returnTime', e.target.value)} /></Field>
          </div>
          {!onRent && <Field label="Car class" htmlFor="ch-class"><Select id="ch-class" value={f.classId} onChange={(e) => set('classId', e.target.value)}>{classes.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</Select></Field>}
          <div className="grid grid-cols-2 gap-3">
            {!onRent && <Field label="Pick-up branch" htmlFor="ch-pl"><Select id="ch-pl" value={f.pickupLocationId} onChange={(e) => set('pickupLocationId', e.target.value)}>{locations.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</Select></Field>}
            <Field label="Return branch" htmlFor="ch-rl"><Select id="ch-rl" value={f.returnLocationId} onChange={(e) => set('returnLocationId', e.target.value)}>{locations.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</Select></Field>
          </div>
          {!onRent && extras.length > 0 && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-[13px] font-semibold text-fg">Extras</legend>
              {extras.map((x) => (
                <label key={x.code} className="flex items-center justify-between gap-3 text-sm">
                  <span>{x.label}</span>
                  <Input aria-label={`${x.label} quantity`} type="number" min={0} max={10} className="w-20" value={f.extras[x.code] ?? 0} onChange={(e) => set('extras', { ...f.extras, [x.code]: Math.max(0, Math.min(10, Number(e.target.value) || 0)) })} />
                </label>
              ))}
            </fieldset>
          )}
          {!onRent && protection.length > 0 && (
            <Field label="Protection" htmlFor="ch-prot">
              <Select id="ch-prot" value={f.protection} onChange={(e) => set('protection', e.target.value)}>
                <option value="">Basic (included)</option>
                {protection.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
              </Select>
            </Field>
          )}

          {error && !nothing && <Notice kind="danger">{error}</Notice>}
          {nothing && <p className="text-[13px] text-fg-2">Change something to see the new price.</p>}
          {preview && (
            <div className="rounded-[var(--radius-control)] border border-subtle p-3 text-sm" data-testid="change-preview">
              <p className="mb-2 text-fg-2">Changing: {preview.changes.join(', ')}</p>
              <ul className="mb-2 flex flex-col gap-0.5">
                {preview.lines.map((l, i) => <li key={i} className="flex justify-between gap-3"><span>{l.label}</span><span className="mono">{l.amount}</span></li>)}
              </ul>
              <p className="flex justify-between border-t border-subtle pt-2 font-semibold"><span>New total</span><span className="mono" data-testid="change-total">{preview.total}</span></p>
              <p className="flex justify-between text-fg-2"><span>Was</span><span className="mono">{preview.previousTotal}</span></p>
              {(preview.more || preview.less) && (
                <p className={`mt-1 font-medium ${preview.more ? 'text-warning-fg' : 'text-success-fg'}`}>
                  {preview.more ? `${preview.difference} more to pay` : `${preview.difference} less; refund it from Payments if already paid`}
                </p>
              )}
              {preview.warnings.map((w, i) => <p key={i} className="mt-1 text-[13px] text-warning-fg">{w}</p>)}
              {preview.needsApproval && (
                <Notice kind="warning" className="mt-2">Needs a manager’s approval: {preview.needsApproval.join('; ')}. The booking stays as it is until then.</Notice>
              )}
            </div>
          )}
        </div>
      </Drawer>
    </>
  );
}
