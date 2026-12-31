import { formBlank } from '@rental/property/server';
import { db } from '@/server/db';
import { privateFileResponse } from '@/server/file-response';
import { requirePermission } from '@/server/context';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The blank form as uploaded, to look at and to draw boxes on. Team members who send forms (the same people who see its sample copy). */
export async function GET(_: Request, { params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  if (!UUID.test(id)) return new Response('Not found', { status: 404 });
  try {
    const ctx = await requirePermission(slug, 'property.manage');
    return privateFileResponse(await formBlank(db, ctx.tenant.id, id), false);
  } catch {
    return new Response('Not found', { status: 404 });
  }
}
