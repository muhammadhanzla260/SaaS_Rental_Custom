import Link from 'next/link';
import { notFound } from 'next/navigation';
import { publicListings } from '@rental/property/server';
import { Card, EmptyState, PageTitle } from '@rental/ui';
import { db } from '@/server/db';
import { appUrl, publicBrokerNotices } from '@rental/property/server';
import { TrecNotices } from '../../trec-notices';
import { usd } from '../../[tenant]/ui';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const all = await publicListings(db, slug);
  return { title: all ? `Homes for rent · ${all.business}` : 'Homes for rent' };
}

const facts = (l: { beds: string | null; baths: string | null; sqft: number | null }) =>
  [l.beds && `${Number(l.beds)} bed`, l.baths && `${Number(l.baths)} bath`, l.sqft && `${l.sqft.toLocaleString('en-US')} sq ft`].filter(Boolean).join(' · ');

/** The public list of homes a workspace has for rent. */
export default async function RentalsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const all = await publicListings(db, slug);
  if (!all) notFound();
  return (
    <main id="main" className="mx-auto flex w-full max-w-[1000px] flex-col gap-5 px-4 py-8">
      <PageTitle title={`Homes for rent from ${all.business}`} sub={[all.phone, all.email].filter(Boolean).join(' · ') || undefined} />
      <p className="text-sm">Own a rental home? <Link href={`/rentals/${slug}/owners`} className="font-semibold text-accent-text hover:underline" data-testid="owner-inquiry-link">Have us manage it →</Link></p>
      {all.listings.length === 0 ? <EmptyState title="No homes are available right now" sub="Please check back soon." /> : (
        <div className="grid gap-4 sm:grid-cols-2" data-testid="public-listings">
          {all.listings.map((l) => (
            <Link key={l.id} href={`/rentals/${slug}/${l.slug}`} className="group" data-testid="public-listing">
              <Card className="overflow-hidden p-0 transition group-hover:shadow-md">
                {l.photos[0]
                  ? <img src={`/api/files/${all.tenantId}/${l.photos[0]}`} alt="" className="aspect-[16/10] w-full object-cover" />
                  : <div className="flex aspect-[16/10] w-full items-center justify-center bg-surface-2 text-sm text-fg-3">No photo yet</div>}
                <div className="flex flex-col gap-1 p-4">
                  <p className="text-lg font-bold">{usd(Number(l.rent))}<span className="text-sm font-normal text-fg-3"> / month</span></p>
                  <p className="font-semibold">{l.headline}</p>
                  <p className="text-sm text-fg-3">{[facts(l), `${l.city}, ${l.region}`].filter(Boolean).join(' · ')}</p>
                  {l.availableOn && <p className="text-xs text-fg-3">Available {l.availableOn}</p>}
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}
      <p className="text-center text-xs text-fg-3">We do business in accordance with the Fair Housing Act.</p>
      <TrecNotices notices={await publicBrokerNotices(db, slug, appUrl())} />
    </main>
  );
}
