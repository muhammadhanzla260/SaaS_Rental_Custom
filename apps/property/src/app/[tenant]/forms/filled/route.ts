import { OrgError } from '@rental/platform';
import { formEditsFrom } from '@rental/property';
import { FORM_SUBJECTS, printForms, type FormSubject } from '@rental/property/server';
import { db } from '@/server/db';
import { privateFileResponse } from '@/server/file-response';
import { requirePermission } from '@/server/context';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const maxDuration = 60;

/**
 * The chosen forms filled from a lease, owner, application or home, with the details the team checked and changed,
 * as one PDF: to look at before sending (mode=preview) or to print and sign on paper (mode=print, recorded).
 * Posted, not linked: the details typed in never go into an address.
 */
export async function POST(req: Request, { params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  // Only from our own pages.
  const origin = req.headers.get('origin');
  if (origin && origin !== new URL(req.url).origin && origin !== process.env.APP_URL) return new Response('Not allowed', { status: 403 });
  // A malformed body is a bad request, never a server error (QA JG-R08).
  const f = await req.formData().catch(() => null);
  if (!f) return new Response('Bad request', { status: 400 });
  const type = String(f.get('subjectType') ?? '');
  const id = String(f.get('subjectId') ?? '');
  const ids = f.getAll('template').map(String).filter((x) => UUID.test(x));
  if (!(FORM_SUBJECTS as readonly string[]).includes(type) || !UUID.test(id)) return new Response('Not found', { status: 404 });
  const text = (m: string, status: number) => new Response(m, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  if (!ids.length) return text('Choose at least one form from your library first.', 422);
  try {
    const ctx = await requirePermission(slug, 'property.manage');
    const subject = { type, id } as FormSubject;
    const file = await printForms(db, ctx.tenant.id, ctx.actor, ids, subject, formEditsFrom(f), { preview: f.get('mode') === 'preview' });
    return privateFileResponse(file, false);
  } catch (e) {
    if (e instanceof OrgError && (e.code === 'invalid' || e.code === 'forbidden')) return text(e.message, e.code === 'invalid' ? 422 : 403);
    return new Response('Not found', { status: 404 });
  }
}
