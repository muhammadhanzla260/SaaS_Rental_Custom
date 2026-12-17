import { ownerAgreementDocument } from '@rental/property/server';
import { db } from '@/server/db';
import { privateFileResponse } from '@/server/file-response';

/** The proposal and agreement, for the person holding the link. */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const file = await ownerAgreementDocument(db, token);
  if (!file) return new Response('Not found', { status: 404 });
  return privateFileResponse(file, new URL(req.url).searchParams.has('download'));
}
