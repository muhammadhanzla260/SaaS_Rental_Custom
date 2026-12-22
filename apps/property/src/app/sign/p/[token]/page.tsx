import { cookies, headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { SIGNER_ROLE_LABELS } from '@rental/property';
import { markPacketViewed, signerView } from '@rental/property/server';
import { Card, CardHeader, Notice, PageTitle, Pill } from '@rental/ui';
import { clientIp } from '@/server/context';
import { db } from '@/server/db';
import { ActionForm } from '../../../[tenant]/action-form';
import { Text } from '../../../[tenant]/ui';
import { SIGN_BROWSER_COOKIE } from './browser';
import { declinePacketAction, sendCodeAction, signPacketAction, verifyCodeAction } from './actions';

/** Sending and the last signature fill and lock every PDF; a big packet takes tens of seconds (QA AC-F-02). */
export const maxDuration = 60;
export const metadata = { title: 'Documents to sign', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

const OTHER: Record<string, string> = { waiting: 'Signs after you', sent: 'Has a link', signed: 'Signed', declined: 'Declined', void: 'Cancelled' };

/** A signer reads every document, confirms their email with a code, and signs once for the whole packet. No sign-in. */
export default async function SignPacketPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const v = await signerView(db, token, (await cookies()).get(SIGN_BROWSER_COOKIE)?.value ?? null);
  if (!v) notFound();
  if (v.status === 'sent' && v.packet_status === 'sent') await markPacketViewed(db, token, await clientIp(), (await headers()).get('user-agent'));
  const open = v.status === 'sent' && v.packet_status === 'sent';
  const needCode = open && v.codeRequired && !v.verified;
  const link = (id: string) => `/sign/p/${token}/document/${id}`;

  return (
    <main id="main" className="mx-auto flex w-full max-w-[720px] flex-col gap-4 px-4 py-8">
      <PageTitle title={v.status === 'signed' ? 'You signed' : open ? 'Documents to sign' : 'Nothing to sign'} sub={`${v.title} · ${v.number} · from ${v.business}`} />

      {v.status === 'signed' && <Notice kind="success">Signed as {v.signature_text} on {v.signed_at}. {v.packet_status === 'completed' ? 'Everyone has signed: the signed copies were emailed to you and are below.' : 'You will get the signed copies by email once everyone has signed.'}</Notice>}
      {v.status === 'declined' && <Notice kind="info">You said you will not sign. {v.business} has been told.</Notice>}
      {v.packet_status === 'void' && v.status !== 'signed' && <Notice kind="info">{v.business} cancelled this request. If you still need to sign, ask them for a new link.</Notice>}
      {v.packet_status === 'declined' && v.status !== 'declined' && <Notice kind="info">Someone else declined, so this request has stopped. {v.business} will be in touch.</Notice>}
      {v.status === 'waiting' && <Notice kind="info">It is not your turn yet. You will get an email when it is.</Notice>}

      <Card className="flex flex-col gap-3 p-5" data-testid="packet-documents">
        <CardHeader title={`The documents (${v.documents.length})`} sub={open ? 'Open and read each one before you sign. Signing once signs them all.' : undefined} />
        <ul className="flex flex-col gap-2">
          {v.documents.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle p-3 text-sm">
              <span className="font-semibold">{d.title}</span>
              <a href={link(d.id)} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center px-1 font-semibold text-accent-text underline" data-testid="packet-document">{d.signed ? 'Open the signed copy' : 'Open to read'}</a>
            </li>
          ))}
        </ul>
        {v.others.length > 0 && (
          <div className="text-sm text-fg-2">Also signing: {v.others.map((o, i) => <span key={i}>{i ? ', ' : ''}{o.name} ({o.roleLabel.split(' (')[0]}, {OTHER[o.status] ?? o.status})</span>)}</div>
        )}
      </Card>

      {needCode && (
        <Card className="flex flex-col gap-3 p-5" data-testid="sign-code">
          <CardHeader title="1. Confirm it is you" sub={`We email a 6-digit code to ${v.email.replace(/^(.).*(@.*)$/, '$1…$2')}. It shows the signature is yours.`} />
          <ActionForm action={sendCodeAction.bind(null, token)} submit="Email me a code" variant="secondary" size="lg" testId="send-code" className="flex flex-col [&>button]:w-full sm:[&>button]:w-auto sm:[&>button]:self-start" />
          <ActionForm action={verifyCodeAction.bind(null, token)} submit="Confirm" size="lg" testId="verify-code" className="flex flex-col gap-2 [&>button]:w-full sm:[&>button]:w-auto sm:[&>button]:self-start">
            <Text label="The code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="\d{6}" className="w-36" />
          </ActionForm>
        </Card>
      )}

      {open && !needCode && (
        <ActionForm action={signPacketAction.bind(null, token)} submit="Sign" size="lg" testId="sign-packet" className="stack flex flex-col gap-4 [&>button]:w-full sm:[&>button]:w-auto sm:[&>button]:min-w-40 sm:[&>button]:self-start">
          {v.disclosures.length > 0 && (
            <Card className="flex flex-col gap-3 p-5">
              <CardHeader title="Please read and tick each one" />
              {v.disclosures.map((d) => (
                <label key={d.id} className="flex cursor-pointer items-start gap-3 rounded-lg border border-subtle p-3 text-sm">
                  <input type="checkbox" name="ack" value={`${d.id}:${d.version}`} className="mt-0.5 size-5 shrink-0" />
                  <span><span className="font-semibold">{d.title}</span><span className="mt-1 block whitespace-pre-line text-fg-2">{d.body}</span></span>
                </label>
              ))}
            </Card>
          )}
          <Card className="flex flex-col gap-3 p-5">
            <CardHeader title={v.codeRequired ? '2. Sign' : 'Sign'} sub={`Signing as ${v.name} (${SIGNER_ROLE_LABELS[v.role].split(' (')[0]}). Typing your name and ticking the boxes is your signature.`} />
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-subtle p-3 text-sm" data-testid="esign-consent">
              <input type="checkbox" name="consent" className="mt-0.5 size-5 shrink-0" />
              <span><span className="font-semibold">Consent to sign electronically</span><span className="mt-1 block text-fg-2">{v.consent}</span></span>
            </label>
            {/* Not required in the browser: an empty name gets our own message, not the browser's (QA DR-10). */}
            <Text label="Your full name" name="name" autoComplete="name" defaultValue="" placeholder={v.name} required={false} />
            <Text label="Your title (only if signing for a company or trust)" name="title" required={false} placeholder="Trustee" />
            <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-subtle p-3 text-sm">
              <input type="checkbox" name="agree" className="mt-0.5 size-5 shrink-0" />
              <span>I have read {v.documents.length === 1 ? 'the document' : `all ${v.documents.length} documents`} and I sign {v.documents.length === 1 ? 'it' : 'them'}.</span>
            </label>
          </Card>
        </ActionForm>
      )}

      {open && (
        <details className="rounded-lg border border-subtle p-4 text-sm" data-testid="decline">
          <summary className="flex min-h-11 cursor-pointer items-center font-semibold">I will not sign</summary>
          <ActionForm action={declinePacketAction.bind(null, token)} submit="Tell them I will not sign" variant="danger" className="mt-3 flex flex-col gap-3 [&>button]:self-start">
            <Text label="Why" name="reason" placeholder="The rent is wrong" />
          </ActionForm>
        </details>
      )}

      <footer className="flex flex-col items-center gap-2 text-center text-xs text-fg-3">
        <span>This link is private to you. Do not share it. Questions: {v.business}{v.phone ? `, ${v.phone}` : ''}.</span>
        {v.notices.length > 0 && (
          <span className="flex flex-wrap justify-center gap-3" data-testid="trec-notices">
            {v.notices.map((n) => <a key={n.url} href={n.url} target="_blank" rel="noopener" className="underline">{n.label}</a>)}
          </span>
        )}
        <span>Anyone can check a signed copy at <a href="/sign/verify" className="underline">this page</a>.</span>
      </footer>
    </main>
  );
}
