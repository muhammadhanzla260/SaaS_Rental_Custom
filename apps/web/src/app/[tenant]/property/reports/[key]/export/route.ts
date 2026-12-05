import { REPORTS, reportCsv, reportPdf, runReport } from '@rental/property/server';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const file = (body: string | Buffer, type: string, name: string, inline = false) => new Response(typeof body === 'string' ? body : new Uint8Array(body), {
  headers: {
    'Content-Type': type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"`,
  },
});

/** A report as CSV or PDF. */
export async function GET(req: Request, { params }: { params: Promise<{ tenant: string; key: string }> }) {
  const { tenant: slug, key } = await params;
  const q = new URL(req.url).searchParams;
  const ctx = await pageContext(slug, 'property.view');
  const stamp = new Date().toISOString().slice(0, 10);
  if (!REPORTS.some((r) => r.key === key)) return new Response('Not found', { status: 404 });
  const from = q.get('from') ?? undefined;
  const to = q.get('to') ?? undefined;
  const days = q.get('days');
  const report = await runReport(db, ctx.tenant.id, key, {
    from: from && DATE.test(from) ? from : undefined, to: to && DATE.test(to) ? to : undefined, days: days && /^\d{1,3}$/.test(days) ? Number(days) : undefined,
  }).catch(() => null);
  if (!report) return new Response('Check the dates and try again.', { status: 400 });
  if (q.get('format') === 'pdf') return file(reportPdf(report, ctx.tenant.name), 'application/pdf', `${key}-${stamp}.pdf`, true);
  return file(reportCsv(report), 'text/csv; charset=utf-8', `${key}-${stamp}.csv`);
}
