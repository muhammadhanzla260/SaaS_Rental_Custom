import { getFile, readFileBytes } from '@rental/platform';
import { db } from '@/server/db';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new Response('Not found', { status: 404 });

/**
 * Public pictures only: listing photos and logos. Every private file (leases, inspections, statements)
 * has its own permission-checked route, so here it is "not found".
 */
export async function GET(_req: Request, { params }: { params: Promise<{ tenantId: string; fileId: string }> }) {
  const { tenantId, fileId } = await params;
  if (!UUID.test(tenantId) || !UUID.test(fileId)) return notFound();
  const file = await getFile(db, tenantId, fileId);
  if (!file?.isPublic) return notFound();
  const bytes = await readFileBytes(file);
  if (!bytes) return notFound();
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': file.mime,
      'Content-Length': String(bytes.length),
      // File ids are immutable: a new upload gets a new id.
      'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      // An SVG logo must never run scripts when opened directly.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
}
