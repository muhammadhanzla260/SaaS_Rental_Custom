import Link from 'next/link';
import { notFound } from 'next/navigation';
import { publicListing, SCREENING_CONSENT } from '@rental/property/server';
import { Card, CardHeader, PageTitle } from '@rental/ui';
import { db } from '@/server/db';
import { appUrl, publicBrokerNotices } from '@rental/property/server';
import { TrecNotices } from '../../../trec-notices';
import { ActionForm } from '../../../[tenant]/action-form';
import { Text, usd } from '../../../[tenant]/ui';
import { applyAction } from './actions';

export const metadata = { title: 'Apply', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/** The rental application: the applicant's details, each disclosure ticked, and consent to screening. */
export default async function ApplyPage({ params }: { params: Promise<{ slug: string; listing: string }> }) {
  const { slug, listing } = await params;
  const found = await publicListing(db, slug, listing);
  if (!found) notFound();
  const l = found.listing;
  const fee = Number(l.fee);
  return (
    <main id="main" className="mx-auto flex w-full max-w-[680px] flex-col gap-4 px-4 py-8">
      <p className="text-sm"><Link href={`/rentals/${slug}/${l.slug}`} className="text-accent-text hover:underline">← Back to the home</Link></p>
      <PageTitle title={`Apply for ${l.headline}`} sub={`${usd(Number(l.rent))} a month · ${found.business}`} />
      <ActionForm action={applyAction.bind(null, slug, l.slug)} submit={found.feeOnline ? 'Continue to payment' : 'Send application'} size="lg" testId="apply-form" className="stack flex flex-col gap-4 [&>button]:self-start">
        <Card className="flex flex-col gap-3 p-5">
          <CardHeader title="About you" />
          <div className="grid gap-3 sm:grid-cols-2">
            <Text label="First name" name="firstName" autoComplete="given-name" />
            <Text label="Last name" name="lastName" autoComplete="family-name" />
            <Text label="Email" name="email" type="email" autoComplete="email" />
            <Text label="Phone" name="phone" type="tel" autoComplete="tel" />
          </div>
          <Text label="Where you live now" name="currentAddress" autoComplete="street-address" />
          <div className="grid gap-3 sm:grid-cols-2">
            <Text label="Move-in date you want" name="moveInOn" type="date" required={false} />
            <Text label="People who will live here" name="occupants" inputMode="numeric" defaultValue="1" />
            <Text label="Monthly income before tax $" name="income" inputMode="decimal" required={false} />
            <Text label="Employer" name="employer" required={false} />
          </div>
          <Text label="Pets" name="pets" required={false} hint="Kind and number, or leave blank" />
          <label className="flex flex-col gap-1 text-sm font-semibold">Anything else we should know
            <textarea name="message" rows={3} maxLength={2000} className="rounded-lg border border-subtle bg-surface px-3 py-2 font-normal" />
          </label>
          {/* Bots fill this; people never see it. */}
          <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 opacity-0" />
        </Card>

        <Card className="flex flex-col gap-3 p-5" data-testid="apply-disclosures">
          <CardHeader title="Please read and tick each one" />
          {found.disclosures.map((d) => (
            <label key={d.id} className="flex items-start gap-3 rounded-lg border border-subtle p-3 text-sm">
              <input type="checkbox" name="ack" value={`${d.id}:${d.version}`} required className="mt-0.5 size-5 shrink-0" />
              <span><span className="font-semibold">{d.title}</span><span className="mt-1 block whitespace-pre-line text-fg-2">{d.body}</span></span>
            </label>
          ))}
          {found.screening && (
            <label className="flex items-start gap-3 rounded-lg border border-subtle p-3 text-sm">
              <input type="checkbox" name="screeningConsent" required className="mt-0.5 size-5 shrink-0" />
              <span><span className="font-semibold">Screening consent</span><span className="mt-1 block text-fg-2">{SCREENING_CONSENT}</span></span>
            </label>
          )}
          <p className="text-xs text-fg-3">
            {fee > 0 && !found.feeOnline ? `The application fee is ${usd(fee)}. We will tell you how to pay it. ` : ''}
            We keep a record of what you ticked, when, and from which internet address.
          </p>
        </Card>

        {found.feeOnline && (
          <Card className="flex flex-col gap-3 p-5" data-testid="apply-fee">
            <CardHeader title={`Application fee: ${usd(fee)}`} sub={`You pay it on the next page, ${found.feeByCard ? 'by card or bank' : 'from your bank account'}.`} />
            <p className="text-sm text-fg-2">We start reviewing your application as soon as the fee is paid. Your answers are saved, and we email you a link, so you can come back if the page closes.</p>
          </Card>
        )}
      </ActionForm>
      <p className="text-xs text-fg-3">We do business in accordance with the Fair Housing Act.</p>
      <TrecNotices notices={await publicBrokerNotices(db, slug, appUrl())} />
    </main>
  );
}
