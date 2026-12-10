import { ownerStatementPdf } from '@rental/property/server';
import { db } from '@/server/db';
import { privateFileResponse } from '@/server/file-response';
import { pageContext } from '@/server/guards';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An owner statement as a PDF, for the team. */
export async function GET(_: Request, { params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  if (!UUID.test(id)) return new Response('Not found', { status: 404 });
  const ctx = await pageContext(slug, 'property.view');
  const pdf = await ownerStatementPdf(db, ctx.tenant.id, id).catch(() => null);
  if (!pdf) return new Response('Not found', { status: 404 });
  return privateFileResponse({ filename: pdf.filename, mime: 'application/pdf', bytes: pdf.bytes });
}
