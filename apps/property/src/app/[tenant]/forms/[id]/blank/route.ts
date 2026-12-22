import { formBlank } from '@rental/property/server';
import { db } from '@/server/db';
import { privateFileResponse } from '@/server/file-response';
import { requirePermission } from '@/server/context';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The blank form as uploaded, for drawing boxes on it. Team members who manage settings only. */
export async function GET(_: Request, { params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  if (!UUID.test(id)) return new Response('Not found', { status: 404 });
  try {
    const ctx = await requirePermission(slug, 'settings.manage');
    return privateFileResponse(await formBlank(db, ctx.tenant.id, id), false);
  } catch {
    return new Response('Not found', { status: 404 });
  }
}
