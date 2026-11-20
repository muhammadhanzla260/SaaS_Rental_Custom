'use client';

import { ShareLink } from '@/components/share-link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Button, Card, CardHeader, Field, Input, Modal, Notice, Pill, useToast } from '@/components/kit';
import { SignaturePad } from '@/components/signature-pad';
import { customerLinkAction, signAtCounterAction } from '@/server/actions/car-portal';

export type AgreementView = {
  signable: boolean;
  signed: { signerName: string; signedAt: string; method: 'counter' | 'link'; version: number } | null;
  previous: { version: number; signedAt: string } | null;
  title: string; titleAr: string; hash: string;
  sections: { heading: string; headingAr: string; body: string[] }[];
  drivers: string[];
};

/** The rental agreement: status, sign at the counter, or send the customer their link to sign. */
export function AgreementCard({ slug, reservationId, view, canAct, locale }: { slug: string; reservationId: string; view: AgreementView; canAct: boolean; locale: string }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [signing, setSigning] = useState(false);
  const [signer, setSigner] = useState(view.drivers[0] ?? '');
  const [sig, setSig] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);

  const copyLink = () =>
    start(async () => {
      const r = await customerLinkAction(slug, reservationId);
      if (!r.ok) return toast(r.error, 'error');
      setLink(r.data!.url);
      await navigator.clipboard?.writeText(r.data!.url).catch(() => {});
      toast('Customer link ready below');
    });

  return (
    <Card className="flex flex-col gap-3 p-5" data-testid="agreement-card">
      <CardHeader
        title="Rental agreement"
        sub="Filled from this booking's locked terms. A changed booking is signed again."
        actions={
          canAct ? (
            <div className="flex flex-wrap gap-2">
              {view.signable && !view.signed && <Button size="sm" onClick={() => { setSig(null); setSigning(true); }}>Sign at the counter</Button>}
              <Button size="sm" variant="secondary" pending={pending && !signing} onClick={copyLink}>Customer link</Button>
            </div>
          ) : undefined
        }
      />
      {view.signed ? (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <Pill tone="success">Signed</Pill>
          {view.signed.signerName} · {new Date(view.signed.signedAt).toLocaleString(locale)} · {view.signed.method === 'link' ? 'from the customer link' : 'at the counter'}{view.signed.version > 1 ? ` · version ${view.signed.version}` : ''}
        </p>
      ) : view.signable ? (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <Pill tone="warning">Not signed</Pill>
          {view.previous ? `The booking changed after version ${view.previous.version} was signed; it needs a new signature.` : 'Sign at the counter, or send the customer their link.'}
        </p>
      ) : (
        <p className="text-sm text-fg-2">The agreement can be signed once the booking is confirmed.</p>
      )}
      {link && <ShareLink url={link} message="Your car booking: upload your documents and sign the rental agreement here:" />}

      <Modal
        open={signing}
        onClose={() => setSigning(false)}
        width={720}
        title={`${view.title} · ${view.titleAr}`}
        sub="Let the customer read it, then sign below."
        footer={
          <>
            <Button variant="secondary" onClick={() => setSigning(false)}>Cancel</Button>
            <Button
              pending={pending}
              disabled={!sig || !signer.trim()}
              onClick={() =>
                start(async () => {
                  const r = await signAtCounterAction(slug, reservationId, { signerName: signer, signature: sig!, shownHash: view.hash });
                  if (!r.ok) return toast(r.error, 'error');
                  setSigning(false);
                  toast('Agreement signed');
                  router.refresh();
                })
              }
            >
              Sign agreement
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="max-h-[300px] overflow-y-auto rounded-[var(--radius-control)] border border-subtle p-4 text-[13px] leading-relaxed" tabIndex={0} aria-label="Agreement text">
            {view.sections.map((s) => (
              <section key={s.heading} className="mb-3">
                <h3 className="font-semibold">{s.heading} <span className="font-normal text-fg-2"> · </span><span lang="ar" dir="rtl" className="font-normal text-fg-2">{s.headingAr}</span></h3>
                {s.body.map((p, i) => <p key={i} className="mt-1">{p}</p>)}
              </section>
            ))}
          </div>
          <Field label="Signed by" htmlFor="ag-name"><Input id="ag-name" value={signer} onChange={(e) => setSigner(e.target.value)} /></Field>
          <SignaturePad onChange={setSig} />
          {!sig && <Notice kind="info">The customer signs in the box with a finger or the mouse.</Notice>}
        </div>
      </Modal>
    </Card>
  );
}
