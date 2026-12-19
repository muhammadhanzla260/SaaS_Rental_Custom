import { signingDocument } from '@rental/property/server';
import { db } from '@/server/db';
import { privateFileResponse } from '@/server/file-response';

/** The lease being signed, for the person holding the signing link. */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const file = await signingDocument(db, token);
  if (!file) return new Response('Not found', { status: 404 });
  return privateFileResponse(file, new URL(req.url).searchParams.has('download'));
}
