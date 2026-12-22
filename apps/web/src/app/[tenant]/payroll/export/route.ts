import { exportPayroll } from '@rental/db';
import { OrgError } from '@rental/platform';
import { pageContext } from '@/server/guards';
import { clientIp } from '@/server/context';
import { db } from '@/server/db';

export const dynamic = 'force-dynamic';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A link (or a browser prefetching one) must not mark a period exported: exports are a POSTed form. */
export function GET() {
  return new Response('Use the export buttons on the Payroll page.', { status: 405, headers: { Allow: 'POST', 'Content-Type': 'text/plain; charset=utf-8' } });
}

/** Payroll CSV for a pay period: form fields start, end, kind=summary|shifts. */
export async function POST(req: Request, { params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  // Only our own Payroll page may post here (a form on another site cannot mark a period exported).
  const origin = req.headers.get('origin');
  if (origin && origin !== new URL(req.url).origin && origin !== process.env.APP_URL?.replace(/\/$/, '')) return new Response('Forbidden.', { status: 403 });
  const ctx = await pageContext(slug, 'payroll.manage');
  const form = await req.formData().catch(() => null);
  const field = (k: string) => { const v = form?.get(k); return typeof v === 'string' ? v : ''; };
  const start = field('start');
  const end = field('end');
  const kind = field('kind') === 'shifts' ? 'shifts' : 'summary';
  // Exporting marks the period as exported: not from a read-only support session.
  if (ctx.readOnly) return new Response('Read-only session.', { status: 403 });
  if (!DATE.test(start) || !DATE.test(end)) return new Response('Unknown pay period.', { status: 400 });
  try {
    const out = await exportPayroll(db, ctx.tenant.id, { type: ctx.impersonation ? 'platform' : 'user', userId: ctx.user.id, ip: await clientIp() }, { start, end }, kind);
    // A byte-order mark so Excel opens names with accents correctly.
    return new Response(`\uFEFF${out.body}`, {
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${out.filename}"`, 'Cache-Control': 'private, no-store' },
    });
  } catch (e) {
    if (e instanceof OrgError) return new Response(e.message, { status: 409, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    throw e;
  }
}
