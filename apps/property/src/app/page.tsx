import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getSession } from '@/server/context';
import { landingFor } from '@/server/landing';
import { PropertyHome } from '@/components/marketing/property-home';

export const metadata: Metadata = {
  title: 'Property management software for trust accounting and owner payouts · Rent Hatch',
  description: 'Rent, owner payouts, trust accounting, repairs and leasing in one system, built for property managers who hold other people’s money. Early access is open.',
  alternates: { canonical: 'https://property.renthatch.org/' },
};

/** Signed in: straight to the workspace. Signed out: the property home (P1). */
export default async function Home() {
  const session = await getSession();
  if (session?.user.emailVerified) redirect(await landingFor(session.user.id));
  return <PropertyHome />;
}
