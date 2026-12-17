import { notFound } from 'next/navigation';
import { onlineCatalog } from '@rental/cars/server';
import { themeCss, type Corners } from '@rental/kernel';
import { getTenantBySlug } from '@rental/platform';
import { carsEnabled } from '@/lib/features';
import { fileUrl } from '@/lib/urls';
import { db } from '@/server/db';
import { BookingFlow } from './booking-flow';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ tenant: string }> }) {
  const t = await getTenantBySlug(db, (await params).tenant).catch(() => null);
  // Anything else is a "not found" page: it must not say "Book a car" in the tab.
  if (!carsEnabled() || !t || !t.verticals.includes('cars')) return { title: 'Page not found', robots: { index: false, follow: false } };
  return { title: `Book a car · ${t.name}`, robots: { index: true, follow: false } };
}

/** The public booking page of a car rental business (QA DR-29): no login, the business's own brand. */
export default async function BookPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  // Car rental is hidden unless switched on (CARS_ENABLED).
  if (!carsEnabled() || !/^[a-z0-9-]{3,40}$/.test(slug)) notFound();
  const t = await getTenantBySlug(db, slug);
  if (!t || !['trial', 'active', 'past_due'].includes(t.status) || !t.verticals.includes('cars')) notFound();
  const catalog = await onlineCatalog(db, t.id);
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: themeCss(t.brandColor, t.radius as Corners) }} />
      {catalog ? (
        <BookingFlow
          slug={slug}
          tenantId={t.id}
          business={{ name: t.name, phone: t.phone ?? null, logo: fileUrl(t.id, t.logoFileId), country: t.country, locale: t.locale }}
          catalog={catalog}
        />
      ) : (
        <main id="main" className="mx-auto grid min-h-dvh max-w-lg place-items-center px-[var(--gutter)] text-center">
          <div>
            <h1 className="font-display text-3xl font-extrabold text-fg">{t.name}</h1>
            <p className="mt-3 text-fg-2">Online booking is not open yet. {t.phone ? `Call us on ${t.phone} to book.` : 'Please contact us to book.'}</p>
          </div>
        </main>
      )}
    </>
  );
}
