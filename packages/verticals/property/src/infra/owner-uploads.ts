/**
 * Files an owner sends us: photos and papers with the public inquiry form (kept on the lead, office only),
 * and uploads from the owner portal. Nothing here is published or ticks a checklist step: the office does that.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, OrgError, type UploadedFile } from '@rental/platform';
import type { Db, Tx } from '../db';
import { DOCUMENT_KIND_LABELS, type DocumentKind, SENSITIVE_KINDS, uploadDocumentTx } from './documents';
import { notifyApproversTx } from './notices';
import { asPortal } from './portal';
import { run } from './run';

export const INQUIRY_MAX_PHOTOS = 5;
export const INQUIRY_MAX_PAPERS = 3;
export const OWNER_UPLOAD_MAX = 5;

/** What an owner may send. W-9 and ID copies are filed under the owner, never under a (possibly shared) home. */
export const OWNER_UPLOAD_KINDS = ['photo', 'agreement', 'insurance', 'invoice', 'w9', 'id', 'other'] as const satisfies readonly DocumentKind[];
export const OWNER_UPLOAD_LABELS: Record<(typeof OWNER_UPLOAD_KINDS)[number], string> = {
  photo: 'Photo of the home', agreement: 'Deed or agreement', insurance: 'Insurance', invoice: 'Invoice or receipt', w9: 'W-9 tax form', id: 'ID', other: 'Something else',
};

const isPhoto = (f: UploadedFile) => f.mime.startsWith('image/');
const isPaper = (f: UploadedFile) => f.mime === 'application/pdf' || isPhoto(f);

export type InquiryFiles = { photos?: UploadedFile[]; papers?: UploadedFile[] };

export async function attachInquiryFilesTx(tx: Tx, tenantId: string, leadId: string, { photos = [], papers = [] }: InquiryFiles) {
  if (photos.length > INQUIRY_MAX_PHOTOS) throw new OrgError(`Add up to ${INQUIRY_MAX_PHOTOS} photos.`, 'invalid');
  if (papers.length > INQUIRY_MAX_PAPERS) throw new OrgError(`Add up to ${INQUIRY_MAX_PAPERS} documents.`, 'invalid');
  if (!photos.every(isPhoto)) throw new OrgError('Choose photos only under Photos.', 'invalid');
  if (!papers.every(isPaper)) throw new OrgError('Send documents as a PDF or a photo.', 'invalid');
  const actor: Actor = { type: 'customer', userId: `lead:${leadId}` };
  for (const f of photos) await uploadDocumentTx(tx, tenantId, actor, { subjectType: 'owner_lead', subjectId: leadId, kind: 'photo' }, f);
  for (const f of papers) await uploadDocumentTx(tx, tenantId, actor, { subjectType: 'owner_lead', subjectId: leadId, kind: 'other' }, f);
}

const ownerUploadSchema = z.object({
  propertyId: z.uuid('Choose the home.').nullish(),
  kind: z.enum(OWNER_UPLOAD_KINDS, 'Choose what it is.'),
  title: z.string().trim().max(200).optional(),
});

/** An owner sends photos or papers about one of their homes, or a tax form or ID about themselves. */
export async function ownerUploadDocuments(db: Db, tenantId: string, partyId: string, input: z.input<typeof ownerUploadSchema>, files: UploadedFile[]) {
  const d = ownerUploadSchema.parse(input);
  if (!files.length) throw new OrgError('Choose a photo or document.', 'invalid');
  if (files.length > OWNER_UPLOAD_MAX) throw new OrgError(`Send up to ${OWNER_UPLOAD_MAX} files at a time.`, 'invalid');
  if (!files.every(isPaper)) throw new OrgError('Send a photo or a PDF.', 'invalid');
  if (d.kind === 'photo' && !files.every(isPhoto)) throw new OrgError('That is not a photo. Choose another type for documents.', 'invalid');
  const personal = SENSITIVE_KINDS.includes(d.kind);
  if (!personal && !d.propertyId) throw new OrgError('Choose the home.', 'invalid');
  // Read as the owner, so row-level security decides which homes are theirs.
  const [home] = personal ? [] : await asPortal(db, tenantId, 'owner', partyId, async (tx) =>
    Array.from(await tx.execute<{ id: string; name: string }>(sql`select id, name from property.properties where id = ${d.propertyId!}`)));
  if (!personal && !home) throw new OrgError('We could not find that home.', 'not_found');
  return run(db, tenantId, async (tx) => {
    const actor: Actor = { type: 'customer', userId: `owner:${partyId}` };
    const ids: string[] = [];
    for (const [i, f] of files.entries()) {
      ids.push(await uploadDocumentTx(tx, tenantId, actor, {
        subjectType: personal ? 'owner' : 'property', subjectId: personal ? partyId : home!.id, kind: d.kind, shareOwner: true,
        title: d.title ? (files.length > 1 ? `${d.title.slice(0, 190)} (${i + 1})` : d.title) : undefined,
      }, f));
    }
    const [who] = Array.from(await tx.execute<{ name: string }>(sql`select display_name as name from public.customers where id = ${partyId}`));
    await notifyApproversTx(tx, tenantId, {
      type: 'prop_deadline', key: `owner-upload:${ids[0]}`, path: personal ? '/documents?about=owner' : `/documents?about=property&property=${home!.id}`,
      what: `${who?.name ?? 'An owner'} sent ${files.length === 1 ? 'a file' : `${files.length} files`} (${DOCUMENT_KIND_LABELS[d.kind]})${home ? ` for ${home.name}` : ''}`,
    });
    return ids;
  });
}
