'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { DOC_LABELS, STATE_LABEL, type DocKind, type RequirementState } from '@rental/cars';
import { Button, Card, Field, Input, Notice, Pill, useToast } from '@/components/kit';
import { SignaturePad } from '@/components/signature-pad';
import { portalSignAction, portalUploadAction } from '@/server/actions/car-portal';

type Need = { key: string; label: string; state: RequirementState; twoSided: boolean; rejectionReason: string | null };
export type PortalView = {
  business: { name: string; phone: string | null; email: string | null };
  booking: { number: string; status: string; open: boolean; car: string; pickup: string; return: string; branch: string; address: string; total: string };
  drivers: { driverId: string; name: string; role: 'primary' | 'additional'; needs: Need[] }[];
  agreement: { signable: boolean; signed: { signerName: string; signedAt: string } | null; title: string; titleAr: string; sections: { heading: string; headingAr: string; body: string[] }[]; hash: string; signedBefore: boolean };
};

const TONE: Record<RequirementState, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = {
  verified: 'success', pending: 'info', rejected: 'danger', expired: 'danger', expires_during: 'warning', missing: 'neutral',
};
// What the customer reads: "Waiting for a check" is from the office's point of view.
const CUSTOMER_STATE: Partial<Record<RequirementState, string>> = { pending: 'Received, being checked', verified: 'Accepted' };

export function BookingPortal({ token, logo, view }: { token: string; logo: string | null; view: PortalView }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState<{ driverId: string; kind: string; twoSided: boolean } | null>(null);
  const [number, setNumber] = useState('');
  const [expires, setExpires] = useState('');
  const [front, setFront] = useState<File | null>(null);
  const [back, setBack] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [signer, setSigner] = useState(view.drivers[0]?.name ?? '');
  const [sig, setSig] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const b = view.booking;
  const a = view.agreement;
  const outstanding = view.drivers.flatMap((d) => d.needs.filter((n) => n.state !== 'verified' && n.state !== 'pending')).length;

  const send = () =>
    start(async () => {
      if (!open) return;
      const fd = new FormData();
      fd.set('driverId', open.driverId);
      fd.set('kind', open.kind);
      fd.set('number', number);
      if (expires) fd.set('expiresOn', expires);
      if (front) fd.set('front', front);
      if (back) fd.set('back', back);
      const r = await portalUploadAction(token, fd);
      if (!r.ok) {
        setErrors(r.fieldErrors ?? {});
        return toast(r.error, 'error');
      }
      setOpen(null);
      toast(r.message ?? 'Sent');
      router.refresh();
    });

  const sign = () =>
    start(async () => {
      if (!sig) return toast('Draw your signature in the box.', 'error');
      const r = await portalSignAction(token, { signerName: signer, signature: sig, shownHash: a.hash });
      if (!r.ok) return toast(r.error, 'error');
      toast(r.message ?? 'Signed');
      router.refresh();
    });

  return (
    <div className="min-h-dvh bg-canvas px-4 py-6">
      <main id="main" className="mx-auto flex max-w-[680px] flex-col gap-5" data-testid="car-portal">
        <header className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {logo && <img src={logo} alt="" className="size-11 rounded-[12px] border border-subtle object-contain p-0.5" />}
          <div>
            <p className="font-display text-lg font-bold">{view.business.name}</p>
            <p className="text-[13px] text-fg-2">Booking <span className="mono">{b.number}</span></p>
          </div>
        </header>

        <Card className="flex flex-col gap-2 p-5">
          <h1 className="font-display text-xl font-bold">{b.car}</h1>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-fg-2">Pick-up</dt><dd>{b.pickup} · {b.branch}{b.address ? `, ${b.address}` : ''}</dd>
            <dt className="text-fg-2">Return</dt><dd>{b.return}</dd>
            <dt className="text-fg-2">Total</dt><dd className="mono">{b.total}</dd>
          </dl>
          {!b.open && <Notice kind="warning">This booking is {b.status.replace('_', ' ')}. Contact {view.business.name} if this is not expected.</Notice>}
        </Card>

        {b.open && (
          <Card className="flex flex-col gap-3 p-5" data-testid="portal-documents">
            <h2 className="text-base font-bold">Documents</h2>
            <p className="text-[13px] text-fg-2">
              {outstanding ? 'Send a clear photo of each document now and pick-up is quicker. Bring the originals too.' : 'Thank you, we have everything we need from you. Bring the originals to pick-up.'}
            </p>
            {view.drivers.map((d) => (
              <div key={d.driverId} className="flex flex-col gap-2">
                {view.drivers.length > 1 && <p className="text-sm font-semibold">{d.name}</p>}
                {d.needs.length === 0 && <p className="text-[13px] text-fg-2">Nothing needed.</p>}
                {d.needs.map((n) => (
                  <div key={n.key} className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] bg-sunken/50 px-3 py-2 text-sm" data-testid={`portal-need-${n.key}`}>
                    <span>
                      {n.label}
                      {n.rejectionReason && <span className="block text-[12px] text-danger-fg">Please send it again: {n.rejectionReason}</span>}
                    </span>
                    <span className="flex items-center gap-2">
                      <Pill tone={TONE[n.state]}>{CUSTOMER_STATE[n.state] ?? STATE_LABEL[n.state]}</Pill>
                      {n.state !== 'verified' && n.state !== 'pending' && (
                        <Button size="sm" variant="secondary" onClick={() => { setOpen({ driverId: d.driverId, kind: n.key, twoSided: n.twoSided }); setNumber(''); setExpires(''); setFront(null); setBack(null); setErrors({}); }}>
                          Send photo
                        </Button>
                      )}
                    </span>
                  </div>
                ))}
                {open && open.driverId === d.driverId && (
                  <div className="flex flex-col gap-3 rounded-[var(--radius-control)] border border-subtle p-3" data-testid="portal-upload">
                    <p className="text-sm font-semibold">{DOC_LABELS[open.kind as DocKind] ?? open.kind}</p>
                    <Field label="Photo of the front" htmlFor="pf-front" error={errors.front}>
                      <input id="pf-front" type="file" accept="image/*,application/pdf" capture="environment" className="text-sm" onChange={(e) => setFront(e.target.files?.[0] ?? null)} />
                    </Field>
                    {open.twoSided && (
                      <Field label="Photo of the back" htmlFor="pf-back" optional>
                        <input id="pf-back" type="file" accept="image/*,application/pdf" capture="environment" className="text-sm" onChange={(e) => setBack(e.target.files?.[0] ?? null)} />
                      </Field>
                    )}
                    <div className="grid grid-cols-2 gap-3">
                      <Field label="Document number" htmlFor="pf-number" error={errors.number}><Input id="pf-number" autoComplete="off" value={number} onChange={(e) => setNumber(e.target.value)} /></Field>
                      <Field label="Expiry date" htmlFor="pf-expiry" optional><Input id="pf-expiry" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} /></Field>
                    </div>
                    <div className="flex justify-end gap-2">
                      <Button variant="ghost" onClick={() => setOpen(null)}>Cancel</Button>
                      <Button pending={pending} onClick={send}>Send</Button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </Card>
        )}

        <Card className="flex flex-col gap-3 p-5" data-testid="portal-agreement">
          <h2 className="text-base font-bold">{a.title} <span className="font-normal text-fg-2"> · </span><span lang="ar" dir="rtl" className="font-normal text-fg-2">{a.titleAr}</span></h2>
          {a.signed ? (
            <Notice kind="success">Signed by {a.signed.signerName} on {new Date(a.signed.signedAt).toLocaleString()}.</Notice>
          ) : !a.signable ? (
            <p className="text-[13px] text-fg-2">You can sign the agreement once the booking is confirmed.</p>
          ) : (
            <>
              {a.signedBefore && <Notice kind="info">Your booking changed since you last signed. Please read and sign the updated agreement.</Notice>}
              <div className="max-h-[360px] overflow-y-auto rounded-[var(--radius-control)] border border-subtle p-4 text-[13px] leading-relaxed" tabIndex={0} aria-label="Agreement text">
                {a.sections.map((s) => (
                  <section key={s.heading} className="mb-3">
                    <h3 className="font-semibold">{s.heading} <span className="font-normal text-fg-2"> · </span><span lang="ar" dir="rtl" className="font-normal text-fg-2">{s.headingAr}</span></h3>
                    {s.body.map((p, i) => <p key={i} className="mt-1">{p}</p>)}
                  </section>
                ))}
              </div>
              <Field label="Full name" htmlFor="ps-name"><Input id="ps-name" value={signer} onChange={(e) => setSigner(e.target.value)} autoComplete="name" /></Field>
              <SignaturePad onChange={setSig} />
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                I have read the agreement and agree to its terms.
              </label>
              <Button pending={pending} disabled={!agreed || !sig || !signer.trim()} onClick={sign}>Sign agreement</Button>
            </>
          )}
        </Card>

        {(view.business.phone || view.business.email) && (
          <p className="text-center text-[12px] text-fg-3">Questions? {[view.business.phone, view.business.email].filter(Boolean).join(' · ')}</p>
        )}
      </main>
    </div>
  );
}
