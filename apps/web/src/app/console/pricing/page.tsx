import { getSitePricing, listSitePricingHistory } from '@rental/db';
import { requirePlatformAdmin } from '@/server/context';
import { db } from '@/server/db';
import { PricingConsole } from './pricing-console';

export const metadata = { title: 'Plans & pricing' };

export default async function PricingPage() {
  const { user } = await requirePlatformAdmin();
  const [current, history] = await Promise.all([getSitePricing(db), listSitePricingHistory(db, user.id)]);
  return <PricingConsole current={current} history={history} siteUrl={process.env.NEXT_PUBLIC_SITE_URL || 'https://renthatch.org'} />;
}
