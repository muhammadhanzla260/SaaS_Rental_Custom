import { publicIabs } from '@rental/property/server';
import { db } from '@/server/db';

/** A brokerage's Information About Brokerage Services, filled with its details, for the link TREC asks for on its website. */
export async function GET(_: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const file = await publicIabs(db, slug).catch(() => null);
  if (!file) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      'Content-Type': 'application/pdf', 'Content-Length': String(file.bytes.length), 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `inline; filename="${file.filename}"`, 'Cache-Control': 'public, max-age=3600',
    },
  });
}
