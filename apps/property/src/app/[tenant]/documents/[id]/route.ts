import { staffDocumentFile } from '@rental/property/server';
import { db } from '@/server/db';
import { privateFileResponse } from '@/server/file-response';
import { pageContext } from '@/server/guards';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A document's file, for team members who can see property records. */
export async function GET(req: Request, { params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  if (!UUID.test(id)) return new Response('Not found', { status: 404 });
  const ctx = await pageContext(slug, 'property.view');
  const file = await staffDocumentFile(db, ctx.tenant.id, id, { sensitive: ctx.can('property.manage') });
  if (!file) return new Response('Not found', { status: 404 });
  return privateFileResponse(file, new URL(req.url).searchParams.has('download'));
}
