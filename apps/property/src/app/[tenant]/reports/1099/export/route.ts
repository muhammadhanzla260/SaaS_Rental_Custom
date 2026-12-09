import { forms1099Csv } from '@rental/property/server';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';

/** The 1099 file for an e-file service. The full TIN only for admins, and audited. */
export async function GET(req: Request, { params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const q = new URL(req.url).searchParams;
  const ctx = await pageContext(slug, 'property.money');
  const year = Number(q.get('year'));
  if (!Number.isInteger(year) || year < 2020 || year > 2100) return new Response('Bad year', { status: 400 });
  const full = q.get('tin') === 'full';
  if (full && !ctx.can('settings.manage')) return new Response('Only an admin can download full tax numbers.', { status: 403 });
  return new Response(await forms1099Csv(db, ctx.tenant.id, { type: 'user', userId: ctx.user.id }, year, full), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `attachment; filename="1099-${year}${full ? '-full-tin' : ''}.csv"`,
    },
  });
}
