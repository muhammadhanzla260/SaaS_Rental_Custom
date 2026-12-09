import { ownerStatementPdf, portalFor } from '@rental/property/server';
import { db } from '@/server/db';
import { privateFileResponse } from '@/server/file-response';
import { getSession } from '@/server/context';

const UUID = /^[0-9a-f-]{36}$/i;

/** The owner's own statement as a PDF. */
export async function GET(_: Request, { params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const session = await getSession();
  const me = session && UUID.test(id) && /^[a-z0-9-]{1,60}$/.test(slug) ? await portalFor(db, session.user.id, slug, 'owner') : null;
  if (!me) return new Response('Not found', { status: 404 });
  const pdf = await ownerStatementPdf(db, me.tenant_id, id, me.party_id).catch(() => null);
  if (!pdf) return new Response('Not found', { status: 404 });
  return privateFileResponse({ filename: pdf.filename, mime: 'application/pdf', bytes: pdf.bytes });
}
