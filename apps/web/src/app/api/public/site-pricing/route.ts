import { DEFAULT_SITE_PRICING } from '@rental/core/site-pricing';
import { getSitePricing } from '@rental/db';
import { db } from '@/server/db';

export const dynamic = 'force-dynamic';

const HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  // Browsers keep it 60 s; the CDN serves it 60 s and refreshes in the background, so a console save shows within ~2 minutes.
  'cache-control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300',
};

/** The marketing site's prices (public: they are on renthatch.org). Falls back to the defaults if the database is down. */
export async function GET() {
  try {
    return Response.json(await getSitePricing(db), { headers: HEADERS });
  } catch {
    return Response.json(DEFAULT_SITE_PRICING, { headers: { ...HEADERS, 'cache-control': 'no-store' } });
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: HEADERS });
}
