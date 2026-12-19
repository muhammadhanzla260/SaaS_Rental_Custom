/** Uploaded files (the platform files table): stored in object storage when configured, else in the row. */
import { createHash, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { withTenant, type AnyDb, type TxOf } from '@rental/platform-db';
import { files } from '@rental/platform-db/schema';
import { objectKey, objectStore } from './storage';

type Db = AnyDb;
type Tx = TxOf<AnyDb>;

export type UploadedFile = { bytes: Buffer; mime: string; filename: string };

/** A form upload as bytes, or null when the field is empty. */
export async function readUpload(file: { size: number; type: string; name: string; arrayBuffer(): Promise<ArrayBuffer> } | string | null): Promise<UploadedFile | null> {
  if (!file || typeof file === 'string' || file.size === 0) return null;
  return { bytes: Buffer.from(await file.arrayBuffer()), mime: file.type, filename: file.name || 'upload' };
}

export async function storeFile(
  tx: Tx,
  tenantId: string,
  userId: string | null,
  file: UploadedFile,
  purpose: string,
  isPublic: boolean,
): Promise<string> {
  const sha256 = createHash('sha256').update(file.bytes).digest('hex');
  // With object storage configured the bytes go to the bucket first; the row only records where.
  const id = randomUUID();
  const store = objectStore();
  if (store) await store.put(objectKey(tenantId, id), file.bytes, file.mime);
  const [row] = await tx
    .insert(files)
    .values({
      tenantId,
      id,
      storage: store ? 's3' : 'db',
      storageKey: store ? objectKey(tenantId, id) : null,
      content: store ? null : file.bytes,
      filename: file.filename.slice(0, 200),
      mime: file.mime,
      sizeBytes: file.bytes.length,
      sha256,
      purpose,
      isPublic,
      uploadedByUserId: userId,
    })
    .returning({ id: files.id });
  return row!.id;
}

export async function getFile(db: Db, tenantId: string, fileId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx
      .select()
      .from(files)
      .where(and(eq(files.tenantId, tenantId), eq(files.id, fileId)))
      .limit(1);
    return rows[0] ?? null;
  });
}
