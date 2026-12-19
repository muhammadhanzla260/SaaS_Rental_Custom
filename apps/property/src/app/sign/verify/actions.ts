'use server';

import { readUpload } from '@rental/platform';
import { verifySignedCopy } from '@rental/property/server';
import { db } from '@/server/db';

export type VerifyResult =
  | { state: 'idle' }
  | { state: 'match'; business: string; title: string; number: string; completedAt: string; signers: string[] }
  | { state: 'no_match' | 'not_pdf' | 'too_big' | 'error' };

const MAX = 25 * 1024 * 1024;

/** Is this PDF exactly a copy that was signed through Rent Hatch? Only its fingerprint is checked; nothing is kept. */
export async function verifyAction(_: VerifyResult, f: FormData): Promise<VerifyResult> {
  try {
    const raw = f.get('file');
    if (raw && typeof raw !== 'string' && raw.size > MAX) return { state: 'too_big' };
    const file = await readUpload(raw);
    if (!file) return { state: 'not_pdf' };
    const r = await verifySignedCopy(db, file.bytes);
    if (!r.ok) return { state: r.reason === 'not_pdf' ? 'not_pdf' : 'no_match' };
    return { state: 'match', business: r.business, title: r.title, number: r.packet_number, completedAt: r.completed_at, signers: r.signers };
  } catch {
    return { state: 'error' };
  }
}
