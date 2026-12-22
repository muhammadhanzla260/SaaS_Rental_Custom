/**
 * A file bigger than one request may carry (the host stops at 4.5 MB) is sent in parts: each part is kept as a
 * private file of the person sending it, and the parts are joined, checked against the whole file's fingerprint,
 * and removed when the form that needs the file is saved (QA AM-02: Mark's listing agreement is 5 MB).
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, getFile, objectStore, OrgError, readFileBytes, storeFile, type UploadedFile } from '@rental/platform';
import type { Db } from '../db';
import { UPLOAD_PART_BYTES, UPLOAD_PARTS_MAX_BYTES } from '../domain/forms';
import { run } from './run';

const PURPOSE = 'upload_part';

const userOf = (actor: Actor) => {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
};

/** Keep one part. Returns its id. */
export function storeUploadPart(db: Db, tenantId: string, actor: Actor, bytes: Buffer) {
  const by = userOf(actor);
  if (!bytes.length || bytes.length > UPLOAD_PART_BYTES) throw new OrgError('That part of the file is the wrong size. Try again.', 'invalid');
  return run(db, tenantId, (tx) => storeFile(tx, tenantId, by, { filename: 'part', mime: 'application/octet-stream', bytes }, PURPOSE, false));
}

export const uploadPartsSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(Math.ceil(UPLOAD_PARTS_MAX_BYTES / UPLOAD_PART_BYTES)),
  name: z.string().trim().min(1).max(200),
  mime: z.string().trim().min(1).max(120),
  size: z.number().int().min(1).max(UPLOAD_PARTS_MAX_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

/** Join the parts this person sent into the whole file, and remove the parts. */
export async function joinUploadParts(db: Db, tenantId: string, actor: Actor, input: z.input<typeof uploadPartsSchema>): Promise<UploadedFile> {
  const by = userOf(actor);
  const d = uploadPartsSchema.parse(input);
  const chunks: Buffer[] = [];
  for (const id of d.ids) {
    const f = await getFile(db, tenantId, id);
    // Only this person's own parts, sent within the hour.
    if (!f || f.purpose !== PURPOSE || f.uploadedByUserId !== by || Date.now() - new Date(f.createdAt).getTime() > 3_600_000) {
      throw new OrgError('Part of the file is missing. Choose the file again.', 'invalid');
    }
    const bytes = await readFileBytes(f);
    if (!bytes) throw new OrgError('Part of the file is missing. Choose the file again.', 'invalid');
    chunks.push(bytes);
  }
  const bytes = Buffer.concat(chunks);
  if (bytes.length !== d.size || createHash('sha256').update(bytes).digest('hex') !== d.sha256) {
    throw new OrgError('The file did not arrive whole. Choose it again.', 'invalid');
  }
  await removeParts(db, tenantId, d.ids);
  return { bytes, mime: d.mime, filename: d.name };
}

async function removeParts(db: Db, tenantId: string, ids: string[]) {
  const store = objectStore();
  const gone = await run(db, tenantId, async (tx) => Array.from(await tx.execute<{ storage_key: string | null }>(sql`
    delete from public.files where purpose = ${PURPOSE} and id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)}) returning storage_key`)));
  // The bytes in the bucket go too; a part left there by a failure is harmless and private.
  if (store?.remove) for (const g of gone) if (g.storage_key) await store.remove(g.storage_key).catch(() => undefined);
}
