import Link from 'next/link';
import { notFound } from 'next/navigation';
import { publicListing } from '@rental/property/server';
import { Card, PageTitle } from '@rental/ui';
import { db } from '@/server/db';
import { appUrl, publicBrokerNotices } from '@rental/property/server';
import { TrecNotices } from '../../../trec-notices';
import { usd } from '../../../[tenant]/ui';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ slug: string; listing: string }> }) {
  const { slug, listing } = await params;
  const found = await publicListing(db, slug, listing);
  return { title: found ? `${found.listing.headline} · ${found.business}` : 'Home for rent' };
}

/** One home for rent, with an Apply button. */
export default async function ListingPage({ params }: { params: Promise<{ slug: string; listing: string }> }) {
  const { slug, listing } = await params;
  const found = await publicListing(db, slug, listing);
  if (!found) notFound();
  const l = found.listing;
  const income = found.incomeMultipleBp > 0 ? Math.round((Number(l.rent) * found.incomeMultipleBp) / 10_000) : 0;
  const rows: [string, string][] = [
    ['Rent', `${usd(Number(l.rent))} a month`],
    ['Deposit', usd(Number(l.deposit))],
    ['Application fee', Number(l.fee) > 0 ? `${usd(Number(l.fee))} per adult` : 'None'],
    ...(l.availableOn ? [['Available', l.availableOn] as [string, string]] : []),
    ...(l.beds ? [['Bedrooms', String(Number(l.beds))] as [string, string]] : []),
    ...(l.baths ? [['Bathrooms', String(Number(l.baths))] as [string, string]] : []),
    ...(l.sqft ? [['Size', `${l.sqft.toLocaleString('en-US')} sq ft`] as [string, string]] : []),
    ['Pets', l.pets || 'Ask us'],
    ...(income ? [['Income needed', `${usd(income)} a month (${found.incomeMultipleBp / 10_000} times the rent)`] as [string, string]] : []),
  ];
  return (
    <main id="main" className="mx-auto flex w-full max-w-[860px] flex-col gap-5 px-4 py-8">
      <p className="text-sm"><Link href={`/rentals/${slug}`} className="text-accent-text hover:underline">← All homes from {found.business}</Link></p>
      <PageTitle title={l.headline} sub={`${l.line1}, ${l.city}, ${l.region}`} />
      {l.photos.length > 0 && (
        <div className="flex snap-x gap-2 overflow-x-auto" data-testid="listing-photos">
          {l.photos.map((p) => <img key={p} src={`/api/files/${found.tenantId}/${p}`} alt="" className="h-64 snap-start rounded-lg object-cover" />)}
        </div>
      )}
      <Card className="p-5">
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          {rows.map(([k, v]) => <div key={k}><dt className="text-fg-3">{k}</dt><dd className="font-semibold">{v}</dd></div>)}
        </dl>
        {l.description && <p className="mt-4 whitespace-pre-line text-sm">{l.description}</p>}
      </Card>
      <div className="flex flex-wrap items-center gap-3">
        <Link href={`/apply/${slug}/${l.slug}`} className="rounded-lg bg-accent px-5 py-2.5 font-semibold text-on-accent hover:opacity-90" data-testid="apply-link">Apply now</Link>
        {(found.phone || found.email) && <span className="text-sm text-fg-3">Questions? {[found.phone, found.email].filter(Boolean).join(' · ')}</span>}
      </div>
      <p className="text-xs text-fg-3">We do business in accordance with the Fair Housing Act.</p>
      <TrecNotices notices={await publicBrokerNotices(db, slug, appUrl())} />
    </main>
  );
}
