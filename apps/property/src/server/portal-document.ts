import { portalDocumentFile, portalFor, type PortalKind } from '@rental/property/server';
import { getSession } from './context';
import { db } from './db';
import { privateFileResponse } from './file-response';

const UUID = /^[0-9a-f-]{36}$/i;
const notFound = () => new Response('Not found', { status: 404 });

/** A document shared with the signed-in owner or tenant. Anything else is "not found", never "forbidden". */
export async function portalDocumentResponse(req: Request, kind: PortalKind, slug: string, id: string) {
  if (!UUID.test(id) || !/^[a-z0-9-]{1,60}$/.test(slug)) return notFound();
  const session = await getSession();
  if (!session) return notFound();
  const me = await portalFor(db, session.user.id, slug, kind);
  if (!me) return notFound();
  const file = await portalDocumentFile(db, me.tenant_id, kind, me.party_id, id);
  return file ? privateFileResponse(file, new URL(req.url).searchParams.has('download')) : notFound();
}
