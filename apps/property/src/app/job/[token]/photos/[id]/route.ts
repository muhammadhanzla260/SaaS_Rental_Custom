import { jobPhotoFile } from '@rental/property/server';
import { db } from '@/server/db';
import { privateFileResponse } from '@/server/file-response';

/** A photo of the job, for the vendor holding the private link. */
export async function GET(_: Request, { params }: { params: Promise<{ token: string; id: string }> }) {
  const { token, id } = await params;
  const file = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? await jobPhotoFile(db, token, id) : null;
  return file ? privateFileResponse(file) : new Response('Not found', { status: 404 });
}
