import { notFound } from 'next/navigation';
import { signingView } from '@rental/property/server';
import { Card, CardHeader, Notice, PageTitle } from '@/components/kit/core';
import { db } from '@/server/db';
import { ActionForm } from '../../[tenant]/property/action-form';
import { Text } from '../../[tenant]/property/ui';
import { signLeaseAction } from './actions';

export const metadata = { title: 'Sign your lease', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/** The tenant reads the lease, ticks each disclosure and signs by typing their name. No sign-in. */
export default async function SignPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const v = await signingView(db, token);
  if (!v) notFound();
  const signed = v.status === 'signed';
  return (
    <main id="main" className="mx-auto flex w-full max-w-[680px] flex-col gap-4 px-4 py-8">
      <PageTitle title={signed ? 'Lease signed' : 'Sign your lease'} sub={`${v.property} · ${v.business}`} />
      {v.provider === 'test' && <Notice kind="warning">Test signing: for trying the steps. A real e-sign service is still to be chosen.</Notice>}
      <Card className="flex flex-col gap-2 p-5">
        <CardHeader title={v.title} sub={`For ${v.tenant}`} />
        <a href={`/sign/${token}/document`} target="_blank" rel="noopener" className="self-start font-semibold text-accent-text hover:underline" data-testid="sign-document">Open the lease to read it</a>
      </Card>
      {signed ? (
        <Notice kind="success">Signed by {v.signer_name} on {v.signed_at} (UTC). The signature certificate is in your tenant portal.</Notice>
      ) : (
        <ActionForm action={signLeaseAction.bind(null, token)} submit="Sign the lease" testId="sign-form" className="stack flex flex-col gap-4 [&>button]:self-start">
          <Card className="flex flex-col gap-3 p-5">
            <CardHeader title="Please read and tick each one" />
            {v.disclosures.map((d) => (
              <label key={d.id} className="flex items-start gap-3 rounded-lg border border-subtle p-3 text-sm">
                <input type="checkbox" name="ack" value={`${d.id}:${d.version}`} required className="mt-1" />
                <span><span className="font-semibold">{d.title}</span><span className="mt-1 block whitespace-pre-line text-fg-2">{d.body}</span></span>
              </label>
            ))}
          </Card>
          <Card className="flex flex-col gap-3 p-5">
            <CardHeader title="Sign" sub="Typing your name and ticking the box is your signature." />
            <Text label="Your full name" name="name" autoComplete="name" />
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" name="agree" required className="mt-1" />
              <span>I have read the lease and agree to sign it electronically.</span>
            </label>
          </Card>
        </ActionForm>
      )}
      <p className="text-center text-xs text-fg-3">This link is private to you. Do not share it.</p>
    </main>
  );
}
