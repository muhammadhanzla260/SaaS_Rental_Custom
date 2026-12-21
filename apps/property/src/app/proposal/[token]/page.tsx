import { notFound } from 'next/navigation';
import { appUrl, brokerNoticesFor, ownerAgreementView } from '@rental/property/server';
import { Card, CardHeader, LinkButton, Notice, PageTitle } from '@rental/ui';
import { db } from '@/server/db';
import { ActionForm } from '../../[tenant]/action-form';
import { Text, usd } from '../../[tenant]/ui';
import { declineAgreementAction, signAgreementAction } from './actions';
import { Opened } from './opened';
import { TrecNotices } from '../../trec-notices';

export const metadata = { title: 'Your management proposal', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/** The owner reads the proposal and agreement, then signs by typing their name or says no. No sign-in. */
export default async function ProposalPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const v = await ownerAgreementView(db, token);
  if (!v) notFound();
  const t = v.terms;
  const p = t.proposal;
  const contact = [v.business_phone, v.business_email].filter(Boolean).join(' or ');
  return (
    <main id="main" className="mx-auto flex w-full max-w-[720px] flex-col gap-4 px-4 py-8">
      {v.status === 'sent' && <Opened token={token} />}
      <PageTitle title={v.status === 'signed' ? 'Thank you, you have signed' : v.status === 'declined' ? 'You said no to this proposal' : 'Your management proposal'} sub={`${t.address} · ${v.business}`} />

      {v.status === 'signed' && (
        <Notice kind="success">{v.signedUp
          ? <>Signed by {v.signer_name} on {v.signed_at}. We also emailed you a link to open your owner account, where you will find your signed agreement.</>
          : <>Signed by {v.signer_name} on {v.signed_at}. A few other papers are still to sign before your owner account opens: we will send them to you{contact ? `, or reach us at ${contact}` : ''}.</>}</Notice>
      )}
      {v.reserve && (
        <Card className={v.reserve.paid ? 'flex flex-col gap-2 p-5' : 'flex flex-col gap-3 border-2 border-accent p-5'} data-testid="proposal-reserve">
          <CardHeader title={v.reserve.paid ? `Repair reserve of ${usd(v.reserve.amount)} paid` : `Last step: pay the ${usd(v.reserve.amount)} repair reserve`} sub="We keep it for you in a trust account, for repairs to your home." />
          {v.refund && <p className="font-semibold">{v.refund}</p>}
          {!v.reserve.paid && <LinkButton href={new URL(v.reserve.link).pathname} size="lg" className="self-start" data-testid="proposal-pay">Pay {usd(v.reserve.amount)}</LinkButton>}
        </Card>
      )}
      {v.status === 'declined' && <Notice>We have let {v.business} know. Changed your mind? Contact us{contact ? ` at ${contact}` : ''} and we will send a new link.</Notice>}

      <Card className="flex flex-col gap-4 p-5" data-testid="proposal-summary">
        <CardHeader title={`For ${t.name}`} sub="The main points. The full document has the comparable homes and everything else." />
        <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          <div><dt className="text-fg-3">Rent we recommend</dt><dd className="text-lg font-semibold">{p.rentMinor ? `${usd(p.rentMinor)} a month` : 'After we compare homes nearby'}</dd></div>
          <div><dt className="text-fg-3">Getting the home ready</dt><dd className="text-lg font-semibold">{p.makeReadyMinor === null ? 'After our inspection' : `About ${usd(p.makeReadyMinor)}${p.makeReadyDays === null ? '' : `, ${p.makeReadyDays} days`}`}</dd></div>
        </dl>
        <div>
          <p className="text-sm font-semibold">Our fees</p>
          <dl className="mt-1 text-sm">
            {p.fees.map(([k, val]) => (
              <div key={k} className="flex flex-col gap-0.5 border-b border-subtle py-2 last:border-0 sm:flex-row sm:justify-between sm:gap-4"><dt className="text-fg-2">{k}</dt><dd className="font-medium sm:text-end">{val}</dd></div>
            ))}
          </dl>
        </div>
        <a href={`/proposal/${token}/document`} target="_blank" rel="noopener" className="self-start font-semibold text-accent-text hover:underline" data-testid="proposal-document">{v.status === 'signed' ? 'Open the document you signed (PDF)' : 'Open the full document (PDF)'}</a>
      </Card>

      {v.status === 'sent' && (
        <>
          <Card className="flex flex-col gap-3 p-5">
            <CardHeader title="Management agreement" sub="These are the terms you agree to by signing." />
            <div className="max-h-[44dvh] overflow-y-auto whitespace-pre-line rounded-lg border border-subtle p-4 text-sm leading-relaxed" tabIndex={0} role="region" aria-label="Agreement text">{t.text}</div>
            {t.iabsUrl && <a href={t.iabsUrl} target="_blank" rel="noopener noreferrer" className="self-start text-sm font-semibold text-accent-text hover:underline">Information About Brokerage Services (Texas notice)</a>}
          </Card>
          <ActionForm action={signAgreementAction.bind(null, token)} submit="Sign the agreement" size="lg" testId="agreement-sign" className="stack flex flex-col gap-4 [&>button]:self-start">
            <Card className="flex flex-col gap-3 p-5">
              <CardHeader title="Sign" sub="Typing your name and ticking the box is your signature." />
              <Text label="Your full name" name="name" autoComplete="name" placeholder={t.name} />
              <Text label="Your title (only if a company or trust owns the home)" name="title" required={false} placeholder="For example: Trustee" />
              <label className="flex items-start gap-3 text-sm">
                <input type="checkbox" name="agree" required className="mt-0.5 size-5 shrink-0" />
                <span>I have read the proposal and the management agreement. I own this home or may sign for its owner, and I agree to sign electronically.</span>
              </label>
              {t.reserveMinor > 0 && <p className="text-sm text-fg-2">After signing you pay a repair reserve of {usd(t.reserveMinor)}. {v.refund}</p>}
            </Card>
          </ActionForm>
          <details className="rounded-xl border border-subtle p-4 text-sm">
            <summary className="flex min-h-11 cursor-pointer items-center font-semibold">No thanks, this is not for me</summary>
            <ActionForm action={declineAgreementAction.bind(null, token)} submit="Say no to this proposal" variant="secondary" size="lg" testId="agreement-decline" className="stack mt-3 flex flex-col gap-3 [&>button]:self-start" confirm="Say no to this proposal? The link stops working for signing.">
              <Text label="What made you decide?" name="reason" maxLength={450} />
            </ActionForm>
          </details>
          {contact && <p className="text-center text-sm text-fg-3">Want to change something first? Contact {v.business} at {contact}.</p>}
        </>
      )}
      <p className="text-center text-xs text-fg-3">This link is private to you. Do not share it.</p>
      <TrecNotices notices={await brokerNoticesFor(db, v.tenantId, appUrl())} />
    </main>
  );
}
