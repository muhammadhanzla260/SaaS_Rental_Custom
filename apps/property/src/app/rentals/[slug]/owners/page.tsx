import Link from 'next/link';
import { notFound } from 'next/navigation';
import { INQUIRY_MAX_PAPERS, INQUIRY_MAX_PHOTOS, publicOwnerPage } from '@rental/property/server';
import { Card, CardHeader, PageTitle } from '@rental/ui';
import { db } from '@/server/db';
import { ActionForm } from '../../../[tenant]/action-form';
import { FilePick } from '../../../[tenant]/file-pick';
import { Text } from '../../../[tenant]/ui';
import { ownerInquiryAction } from './actions';

export const metadata = { title: 'Have us manage your rental' };
export const dynamic = 'force-dynamic';

/** The public owner inquiry form: an owner asks about management and lands in the team's lead pipeline. */
export default async function OwnerInquiryPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ sent?: string }> }) {
  const { slug } = await params;
  const { sent } = await searchParams;
  const w = await publicOwnerPage(db, slug);
  if (!w) notFound();
  return (
    <main id="main" className="mx-auto flex w-full max-w-[680px] flex-col gap-4 px-4 py-8">
      <p className="text-sm"><Link href={`/rentals/${slug}`} className="text-accent-text hover:underline">← Homes for rent</Link></p>
      <PageTitle title="Have us manage your rental" sub={`${w.business} handles leasing, rent, repairs and a clear monthly statement, with one point of contact.`} />
      {sent === '1' ? (
        <Card className="flex flex-col gap-2 p-5" data-testid="inquiry-sent">
          <h2 className="text-lg font-semibold" role="status">We received your inquiry</h2>
          <p className="text-sm text-fg-2">Thank you. {w.business} will be in touch within one business day with a rent estimate and the fee schedule. You do not need to send it again.</p>
          <p className="text-sm"><Link href={`/rentals/${slug}/owners`} className="text-accent-text underline">Ask about another home</Link></p>
        </Card>
      ) : (
      <ActionForm action={ownerInquiryAction.bind(null, slug)} submit="Send" size="lg" testId="owner-inquiry" reset className="stack flex flex-col gap-4 [&>button]:self-start">
        <Card className="flex flex-col gap-3 p-5">
          <CardHeader title="About you and your home" sub="We reply within one business day with a rent estimate and our fee schedule." />
          <Text label="Your name" name="name" autoComplete="name" />
          <div className="grid gap-3 sm:grid-cols-2">
            <Text label="Email" name="email" type="email" autoComplete="email" required={false} />
            <Text label="Phone" name="phone" type="tel" autoComplete="tel" required={false} />
          </div>
          <Text label="Property street" name="propertyAddress" autoComplete="street-address" required={false} />
          <div className="grid grid-cols-[1fr_88px] gap-3">
            <Text label="City" name="city" autoComplete="address-level2" required={false} />
            <Text label="State" name="region" maxLength={2} autoComplete="address-level1" required={false} placeholder="TX" />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Text label="Bedrooms" name="beds" inputMode="decimal" required={false} />
            <Text label="Bathrooms" name="baths" inputMode="decimal" required={false} />
            <Text label="Square feet" name="sqft" inputMode="numeric" required={false} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Text label="Number of homes" name="homes" inputMode="numeric" defaultValue="1" />
            <Text label="Current rent $ (if rented)" name="rent" inputMode="decimal" required={false} />
          </div>
          <Text label="Tell us about the home: kitchen, condition, repairs, occupancy, goals" name="message" required={false} />
          <div className="grid gap-3 sm:grid-cols-2">
            <FilePick name="photos" label="Photos of the home (optional)" button="Add photos" accept="image/*" multiple photo hint={`Up to ${INQUIRY_MAX_PHOTOS}. They help us estimate the rent.`} />
            <FilePick name="papers" label="Documents (optional)" button="Add documents" accept="application/pdf,image/*" multiple hint={`Up to ${INQUIRY_MAX_PAPERS}, PDF or photo. E.g. deed, insurance, current lease.`} />
          </div>
          <p className="text-xs text-fg-3">Only {w.business} sees your files. Please do not send ID or tax forms here.</p>
          <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 opacity-0" />
        </Card>
      </ActionForm>
      )}
      {(w.phone || w.email) && <p className="text-sm text-fg-3">Rather talk? {w.phone && <>Call {w.phone}</>}{w.phone && w.email && ' or '}{w.email && <>email {w.email}</>}.</p>}
    </main>
  );
}
