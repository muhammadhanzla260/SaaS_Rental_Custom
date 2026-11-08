import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { OrgError } from '@rental/db';
import type { ActionResult } from '@/lib/result';
import { ActionError } from '../context';
import { inActionScope } from '../scope';

/** Turns expected errors into a friendly result; anything else is logged and hidden. */
export async function run<T = undefined>(fn: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await inActionScope(fn);
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof OrgError || e instanceof ActionError) return { ok: false, error: e.message };
    if (unstorableText(e)) return { ok: false, error: 'Some text has a character that can’t be saved, such as an emoji. Remove it and try again.' };
    console.error('[action]', e);
    return { ok: false, error: 'Something went wrong on our side. Please try again.' };
  }
}

/** Postgres could not store a character in the database's encoding (QA A-01: emoji on a WIN1252 database). */
function unstorableText(e: unknown): boolean {
  for (let x: unknown = e, i = 0; x && typeof x === 'object' && i < 4; x = (x as { cause?: unknown }).cause, i++) {
    const code = (x as { code?: unknown }).code;
    if (code === '22P05' || code === '22021') return true;
  }
  return false;
}

export async function readUpload(file: FormDataEntryValue | null) {
  if (!file || typeof file === 'string' || file.size === 0) return null;
  return { bytes: Buffer.from(await file.arrayBuffer()), mime: file.type, filename: file.name || 'upload' };
}
