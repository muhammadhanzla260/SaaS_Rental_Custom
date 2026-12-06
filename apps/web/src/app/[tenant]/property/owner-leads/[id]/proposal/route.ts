import { proposalFile } from '@rental/property/server';
import { db } from '@/server/db';
import { privateFileResponse } from '@/server/file-response';
import { pageContext } from '@/server/guards';

/** The owner lead's latest proposal PDF. */
export async function GET(req: Request, { params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return new Response('Not found', { status: 404 });
  const ctx = await pageContext(slug, 'property.view');
  const file = await proposalFile(db, ctx.tenant.id, id);
  if (!file) return new Response('Not found', { status: 404 });
  return privateFileResponse(file, new URL(req.url).searchParams.has('download'));
}
