import { OrgError } from '@rental/platform';
import { previewForm, type FormSubject } from '@rental/property/server';
import { db } from '@/server/db';
import { privateFileResponse } from '@/server/file-response';
import { requirePermission } from '@/server/context';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A sample copy of a form: filled with labels, or from a lease (?lease=) or an owner (?owner=). Not signed, not kept. */
export async function GET(req: Request, { params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  if (!UUID.test(id)) return new Response('Not found', { status: 404 });
  const q = new URL(req.url).searchParams;
  const lease = q.get('lease');
  const owner = q.get('owner');
  const subject: FormSubject | null = lease && UUID.test(lease) ? { type: 'lease', id: lease } : owner && UUID.test(owner) ? { type: 'owner_lead', id: owner } : null;
  try {
    const ctx = await requirePermission(slug, 'property.manage');
    return privateFileResponse(await previewForm(db, ctx.tenant.id, ctx.actor, id, subject), false);
  } catch (e) {
    // A form that cannot be filled says why, so it can be fixed before it is sent.
    if (e instanceof OrgError && e.code === 'invalid') return new Response(e.message, { status: 422, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    return new Response('Not found', { status: 404 });
  }
}
