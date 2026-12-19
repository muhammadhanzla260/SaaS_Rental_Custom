import { packetDocumentFile } from '@rental/property/server';
import { db } from '@/server/db';
import { privateFileResponse } from '@/server/file-response';

/** One document of a signing packet, for the person holding the signing link. */
export async function GET(req: Request, { params }: { params: Promise<{ token: string; docId: string }> }) {
  const { token, docId } = await params;
  const file = await packetDocumentFile(db, token, docId);
  if (!file) return new Response('Not found', { status: 404 });
  return privateFileResponse(file, new URL(req.url).searchParams.has('download'));
}
