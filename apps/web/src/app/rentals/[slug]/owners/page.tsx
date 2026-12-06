import Link from 'next/link';
import { notFound } from 'next/navigation';
import { publicOwnerPage } from '@rental/property/server';
import { Card, CardHeader, PageTitle } from '@/components/kit/core';
import { db } from '@/server/db';
import { ActionForm } from '../../../[tenant]/property/action-form';
import { Text } from '../../../[tenant]/property/ui';
import { ownerInquiryAction } from './actions';

export const metadata = { title: 'Have us manage your rental' };
export const dynamic = 'force-dynamic';

/** The public owner inquiry form: an owner asks about management and lands in the team's lead pipeline. */
export default async function OwnerInquiryPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const w = await publicOwnerPage(db, slug);
  if (!w) notFound();
  return (
    <main id="main" className="mx-auto flex w-full max-w-[680px] flex-col gap-4 px-4 py-8">
      <p className="text-sm"><Link href={`/rentals/${slug}`} className="text-accent-text hover:underline">← Homes for rent</Link></p>
      <PageTitle title="Have us manage your rental" sub={`${w.business} handles leasing, rent, repairs and a clear monthly statement, with one point of contact.`} />
      <ActionForm action={ownerInquiryAction.bind(null, slug)} submit="Send" testId="owner-inquiry" reset className="stack flex flex-col gap-4 [&>button]:self-start">
        <Card className="flex flex-col gap-3 p-5">
          <CardHeader title="About you and your home" sub="We reply within one business day with a rent estimate and our fee schedule." />
          <Text label="Your name" name="name" autoComplete="name" />
          <div className="grid gap-3 sm:grid-cols-2">
            <Text label="Email" name="email" type="email" autoComplete="email" required={false} />
            <Text label="Phone" name="phone" type="tel" autoComplete="tel" required={false} />
          </div>
          <Text label="Property address" name="propertyAddress" autoComplete="street-address" required={false} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Text label="Number of homes" name="homes" inputMode="numeric" defaultValue="1" />
            <Text label="Current rent $ (if rented)" name="rent" inputMode="decimal" required={false} />
          </div>
          <Text label="Goals, occupancy and known repairs" name="message" required={false} />
          <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 opacity-0" />
        </Card>
      </ActionForm>
      {(w.phone || w.email) && <p className="text-sm text-fg-3">Rather talk? {w.phone && <>Call {w.phone}</>}{w.phone && w.email && ' or '}{w.email && <>email {w.email}</>}.</p>}
    </main>
  );
}
