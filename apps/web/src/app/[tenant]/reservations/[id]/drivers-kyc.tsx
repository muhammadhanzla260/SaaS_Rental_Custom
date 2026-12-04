'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { DOC_KINDS, DOC_LABELS, STATE_LABEL, TWO_SIDED, type DocKind, type RequirementState } from '@rental/cars';
import { Button, Card, CardHeader, Checkbox, Drawer, Field, Input, Modal, Notice, Pill, Select, Textarea, useToast } from '@/components/kit';
import { addDocumentAction, decideDocumentAction, revealNumberAction } from '@/server/actions/kyc';

export type KycDoc = {
  id: string; kind: DocKind; label: string; last4: string | null; issuingCountry: string | null; expiresOn: string | null; dateOfBirth: string | null;
  status: 'pending' | 'verified' | 'rejected'; rejectionReason: string | null; hasFront: boolean; hasBack: boolean; source: string;
};
export type KycDriver = {
  driverId: string; name: string; role: 'primary' | 'additional'; customerId: string | null; age: number; resident: boolean; licenceCountry: string; verified: boolean;
  requirements: { key: string; label: string; state: RequirementState; docId: string | null }[];
  documents: KycDoc[]; warnings: string[];
};

const TONE: Record<RequirementState, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = {
  verified: 'success', pending: 'info', rejected: 'danger', expired: 'danger', expires_during: 'warning', missing: 'neutral',
};

type Target = { driver: KycDriver; kind: DocKind };

/** Drivers with the documents the rules ask for: add at the counter, check against the original, verify. */
export function DriversKyc({ slug, reservationId, drivers, canView, canVerify }: { slug: string; reservationId: string; drivers: KycDriver[]; canView: boolean; canVerify: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [target, setTarget] = useState<Target | null>(null);
  const [f, setF] = useState({ kind: 'emirates_id' as DocKind, number: '', issuingCountry: '', fullName: '', dateOfBirth: '', expiresOn: '', verifiedNow: false });
  const [front, setFront] = useState<File | null>(null);
  const [back, setBack] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rejecting, setRejecting] = useState<KycDoc | null>(null);
  const [reason, setReason] = useState('');
  const [numbers, setNumbers] = useState<Record<string, string>>({});

  function openAdd(driver: KycDriver, kind: DocKind) {
    setTarget({ driver, kind });
    setF({ kind, number: '', issuingCountry: kind === 'emirates_id' || kind === 'uae_licence' ? 'AE' : driver.licenceCountry, fullName: driver.name, dateOfBirth: '', expiresOn: '', verifiedNow: canVerify });
    setFront(null);
    setBack(null);
    setErrors({});
  }

  const save = () =>
    start(async () => {
      if (!target) return;
      const fd = new FormData();
      fd.set('reservationId', reservationId);
      if (target.driver.customerId) fd.set('customerId', target.driver.customerId);
      else fd.set('reservationDriverId', target.driver.driverId);
      for (const [k, v] of Object.entries(f)) if (k !== 'verifiedNow' && v) fd.set(k, String(v));
      fd.set('verifiedNow', f.verifiedNow ? '1' : '0');
      if (front) fd.set('front', front);
      if (back) fd.set('back', back);
      const r = await addDocumentAction(slug, fd);
      if (!r.ok) {
        setErrors(r.fieldErrors ?? {});
        return toast(r.error, 'error');
      }
      setTarget(null);
      toast(r.message ?? 'Saved');
      router.refresh();
    });

  const decide = (doc: KycDoc, decision: 'verified' | 'rejected', why?: string) =>
    start(async () => {
      const r = await decideDocumentAction(slug, reservationId, doc.id, decision, why);
      if (!r.ok) return toast(r.error, 'error');
      setRejecting(null);
      toast(r.message ?? 'Saved');
      router.refresh();
    });

  const reveal = (doc: KycDoc) =>
    start(async () => {
      const r = await revealNumberAction(slug, doc.id);
      if (!r.ok) return toast(r.error, 'error');
      setNumbers((n) => ({ ...n, [doc.id]: r.data!.number }));
    });

  const docOf = (d: KycDriver, id: string | null) => (id ? d.documents.find((x) => x.id === id) ?? null : null);

  return (
    <Card className="flex flex-col gap-4 p-5" data-testid="drivers-kyc">
      <CardHeader title="Drivers & documents" sub="What each driver must show before hand-over. Check the original, then verify." />
      {drivers.map((d) => (
        <div key={d.driverId} className="flex flex-col gap-2 border-t border-subtle pt-3 first:border-0 first:pt-0" data-testid={`driver-${d.role}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm">
              <span className="font-semibold">{d.name}</span> <span className="text-fg-3">· {d.role === 'primary' ? 'main driver' : 'additional'} · {d.age} · {d.resident ? 'resident' : 'visitor'} · licence {d.licenceCountry}</span>
            </p>
            <Pill tone={d.verified ? 'success' : 'neutral'}>{d.verified ? 'Verified' : 'Not verified yet'}</Pill>
          </div>
          {d.requirements.length === 0 && <p className="text-[13px] text-fg-2">No documents are required for this driver by the current rules.</p>}
          <ul className="flex flex-col gap-1.5">
            {d.requirements.map((q) => {
              const doc = docOf(d, q.docId);
              return (
                <li key={q.key} className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] bg-sunken/50 px-3 py-2 text-sm" data-testid={`req-${q.key}`}>
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">{q.label}</span>
                    {doc && (
                      <span className="text-[12px] text-fg-2">
                        <span className="mono">•••• {doc.last4}</span>{doc.issuingCountry ? ` · ${doc.issuingCountry}` : ''}{doc.expiresOn ? ` · expires ${doc.expiresOn}` : ''}
                        {numbers[doc.id] && <span className="mono"> · {numbers[doc.id]}</span>}
                        {doc.status === 'rejected' && doc.rejectionReason ? ` · ${doc.rejectionReason}` : ''}
                      </span>
                    )}
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Pill tone={TONE[q.state]}>{STATE_LABEL[q.state]}</Pill>
                    {doc && canView && doc.hasFront && <a className="text-[13px] font-semibold text-accent-text hover:underline" href={`/api/kyc/${slug}/${doc.id}/front`} target="_blank" rel="noreferrer">Front</a>}
                    {doc && canView && doc.hasBack && <a className="text-[13px] font-semibold text-accent-text hover:underline" href={`/api/kyc/${slug}/${doc.id}/back`} target="_blank" rel="noreferrer">Back</a>}
                    {doc && canView && !numbers[doc.id] && <Button size="sm" variant="ghost" onClick={() => reveal(doc)}>Show number</Button>}
                    {doc && q.state === 'pending' && canVerify && (
                      <>
                        <Button size="sm" variant="secondary" pending={pending} onClick={() => decide(doc, 'verified')}>Verify</Button>
                        <Button size="sm" variant="ghost" onClick={() => { setRejecting(doc); setReason(''); }}>Reject</Button>
                      </>
                    )}
                    {q.state !== 'verified' && q.state !== 'pending' && canView && (
                      <Button size="sm" variant={q.state === 'missing' ? 'secondary' : 'ghost'} onClick={() => openAdd(d, q.key as DocKind)}>{q.state === 'missing' ? 'Add' : 'Replace'}</Button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
          {d.warnings.map((w, i) => <Notice key={i} kind="warning">{w}</Notice>)}
          {canView && <button type="button" className="self-start text-[13px] font-semibold text-accent-text hover:underline" onClick={() => openAdd(d, 'passport')}>Add another document</button>}
        </div>
      ))}

      <Drawer
        open={!!target}
        onClose={() => setTarget(null)}
        title={target ? `${DOC_LABELS[f.kind]} · ${target.driver.name}` : ''}
        sub={target?.driver.customerId ? 'Kept on the customer for their next bookings.' : 'Kept with this booking’s driver.'}
        footer={
          <>
            <Button variant="secondary" onClick={() => setTarget(null)}>Cancel</Button>
            <Button pending={pending} onClick={save}>{f.verifiedNow ? 'Save and verify' : 'Save'}</Button>
          </>
        }
      >
        <div className="flex flex-col gap-4" data-testid="kyc-form">
          <Field label="Document" htmlFor="kyc-kind">
            <Select id="kyc-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as DocKind })}>{DOC_KINDS.map((k) => <option key={k} value={k}>{DOC_LABELS[k]}</option>)}</Select>
          </Field>
          <Field label="Number" htmlFor="kyc-number" error={errors.number}><Input id="kyc-number" mono autoComplete="off" value={f.number} invalid={!!errors.number} onChange={(e) => setF({ ...f, number: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Issuing country" htmlFor="kyc-country" hint="Two letters, like AE or IN." error={errors.issuingCountry}><Input id="kyc-country" maxLength={2} value={f.issuingCountry} onChange={(e) => setF({ ...f, issuingCountry: e.target.value.toUpperCase() })} /></Field>
            <Field label="Expires on" htmlFor="kyc-expiry" error={errors.expiresOn}><Input id="kyc-expiry" type="date" value={f.expiresOn} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} /></Field>
            <Field label="Name on the document" htmlFor="kyc-name" optional><Input id="kyc-name" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></Field>
            <Field label="Date of birth" htmlFor="kyc-dob" optional><Input id="kyc-dob" type="date" value={f.dateOfBirth} onChange={(e) => setF({ ...f, dateOfBirth: e.target.value })} /></Field>
          </div>
          <Field label="Photo of the front" htmlFor="kyc-front" optional hint="JPG, PNG, HEIC or PDF, up to 8 MB. On a phone this opens the camera.">
            <input id="kyc-front" type="file" accept="image/*,application/pdf" capture="environment" className="text-sm" onChange={(e) => setFront(e.target.files?.[0] ?? null)} />
          </Field>
          {TWO_SIDED.has(f.kind) && (
            <Field label="Photo of the back" htmlFor="kyc-back" optional>
              <input id="kyc-back" type="file" accept="image/*,application/pdf" capture="environment" className="text-sm" onChange={(e) => setBack(e.target.files?.[0] ?? null)} />
            </Field>
          )}
          {canVerify && (
            <Checkbox id="kyc-verified" checked={f.verifiedNow} onChange={(x) => setF({ ...f, verifiedNow: x })}>
              I checked the original document: the photo, name and dates match the driver.
            </Checkbox>
          )}
        </div>
      </Drawer>

      <Modal
        open={!!rejecting}
        onClose={() => setRejecting(null)}
        title="Reject document"
        sub="Say what is wrong; the customer is asked for a new one."
        footer={
          <>
            <Button variant="secondary" onClick={() => setRejecting(null)}>Cancel</Button>
            <Button variant="danger" pending={pending} disabled={!reason.trim()} onClick={() => rejecting && decide(rejecting, 'rejected', reason)}>Reject</Button>
          </>
        }
      >
        <Field label="Reason" htmlFor="kyc-reason"><Textarea id="kyc-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Photo is blurred / name does not match / expired" /></Field>
      </Modal>
    </Card>
  );
}
