import { openDocumentFile } from '@rental/cars/server';
import { requirePermission } from '@/server/context';
import { db } from '@/server/db';

export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f-]{36}$/i;

/**
 * A driver document photo: only for people allowed to see ID documents in this workspace, every view
 * logged, never cached by a shared cache, never sniffed or run as a page.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ tenant: string; docId: string; side: string }> }) {
  const { tenant: slug, docId, side } = await params;
  if (!UUID.test(docId) || (side !== 'front' && side !== 'back')) return new Response('Not found', { status: 404 });
  let ctx;
  try {
    ctx = await requirePermission(slug, 'kyc.view');
  } catch {
    return new Response('Not found', { status: 404 });
  }
  const f = await openDocumentFile(db, ctx.tenant.id, ctx.actor, docId, side);
  if (!f) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(f.bytes), {
    headers: {
      'Content-Type': f.mime,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(f.mime === 'application/pdf' ? { 'Content-Disposition': 'inline; filename="document.pdf"' } : { 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" }),
    },
  });
}
