/**
 * Documents and photos: leases, agreements, inspection photos, invoices, W-9s and insurance papers,
 * attached to a property, a lease, an owner, a tenant or a vendor. The bytes are stored once in the
 * shared files store; the document row says what they are about and whether the owner or the tenant
 * may see them in their portal. Removing a document hides it but keeps the record.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { type Actor, audit, getFile, OrgError, readFileBytes, storeFile, type UploadedFile } from '@rental/platform';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { asPortal, type PortalKind } from './portal';
import { run } from './run';

export const DOCUMENT_SUBJECTS = ['property', 'lease', 'owner', 'tenant', 'vendor', 'work_order', 'owner_lead', 'application'] as const;
export const DOCUMENT_KINDS = ['lease', 'agreement', 'inspection', 'photo', 'invoice', 'receipt', 'w9', 'insurance', 'license', 'notice', 'id', 'other'] as const;
export type DocumentSubject = (typeof DOCUMENT_SUBJECTS)[number];
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const DOCUMENT_KIND_LABELS: Record<DocumentKind, string> = {
  lease: 'Lease', agreement: 'Agreement', inspection: 'Inspection', photo: 'Photo', invoice: 'Invoice', receipt: 'Receipt',
  w9: 'W-9', insurance: 'Insurance', license: 'License', notice: 'Notice', id: 'ID', other: 'Other',
};

/** What may be uploaded. SVG and HTML are not: they can carry scripts. */
const ALLOWED: Record<string, (b: Buffer) => boolean> = {
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  'image/gif': (b) => b.subarray(0, 4).toString('latin1') === 'GIF8',
  'image/heic': (b) => b.subarray(4, 8).toString('latin1') === 'ftyp',
  'image/heif': (b) => b.subarray(4, 8).toString('latin1') === 'ftyp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': (b) => b[0] === 0x50 && b[1] === 0x4b,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': (b) => b[0] === 0x50 && b[1] === 0x4b,
  'text/csv': () => true,
  'text/plain': () => true,
};
export const DOCUMENT_ACCEPT = Object.keys(ALLOWED).join(',');

const who = (a: Actor) => a.userId ?? a.type;

const uploadSchema = z.object({
  subjectType: z.enum(DOCUMENT_SUBJECTS),
  subjectId: z.uuid(),
  kind: z.enum(DOCUMENT_KINDS),
  title: z.string().trim().max(200).optional(),
  shareOwner: z.boolean().default(false),
  shareTenant: z.boolean().default(false),
  /** A photo of the finished repair. */
  proof: z.boolean().default(false),
});

/** The property a subject belongs to (if any), checking the subject exists. */
async function subjectPropertyTx(tx: Tx, type: DocumentSubject, id: string): Promise<string | null> {
  const found = async (q: ReturnType<typeof sql>) => (await tx.execute<{ p: string | null }>(q))[0];
  let row: { p: string | null } | undefined;
  if (type === 'property') row = await found(sql`select id as p from property.properties where id = ${id}`);
  else if (type === 'lease') row = await found(sql`select property_id as p from property.leases where id = ${id}`);
  else if (type === 'vendor') row = await found(sql`select null::uuid as p from property.vendors where party_id = ${id}`);
  else if (type === 'work_order') row = await found(sql`select property_id as p from property.work_orders where id = ${id}`);
  else if (type === 'owner_lead') row = await found(sql`select null::uuid as p from property.owner_leads where id = ${id}`);
  else if (type === 'application') row = await found(sql`select property_id as p from property.applications where id = ${id}`);
  else row = await found(sql`select null::uuid as p from platform.party_roles where party_id = ${id} and role = ${type}`);
  if (!row) throw new OrgError('Not found.', 'not_found');
  return row.p;
}

/** Upload a document and attach it. Returns the document id. */
export async function uploadDocumentTx(tx: Tx, tenantId: string, actor: Actor, input: z.input<typeof uploadSchema>, file: UploadedFile) {
  const d = uploadSchema.parse(input);
  // A team member, a vendor through their job link (vendor:<id>), a tenant reporting a repair
  // (tenant:<id>), an owner in their portal (owner:<id>), or the public inquiry form (lead:<id>).
  if (!actor.userId || (actor.type !== 'user' && !/^(vendor|tenant|owner|lead):/.test(actor.userId))) throw new OrgError('A team member must do this.', 'forbidden');
  const maxMb = await settingTx(tx, P.documentMaxMb);
  if (!file.bytes.length) throw new OrgError('The file is empty.', 'invalid');
  if (file.bytes.length > maxMb * 1024 * 1024) throw new OrgError(`The file is larger than ${maxMb} MB.`, 'invalid');
  const check = ALLOWED[file.mime];
  if (!check) throw new OrgError('Upload a PDF, a photo (JPEG, PNG, WebP, HEIC), a Word or Excel file, or a CSV.', 'invalid');
  if (!check(file.bytes)) throw new OrgError('The file does not look like what its name says. Save it again and retry.', 'invalid');
  // Vendors never see owner or tenant documents; papers about a vendor are for the office.
  if (d.subjectType === 'vendor' && (d.shareOwner || d.shareTenant)) throw new OrgError('Vendor papers are for your team only.', 'invalid');
  if (d.subjectType === 'owner_lead' && (d.shareOwner || d.shareTenant)) throw new OrgError('Files from an owner inquiry are for your team only.', 'invalid');
  if (d.subjectType === 'application' && (d.shareOwner || d.shareTenant)) throw new OrgError('An application\'s papers are for your team only.', 'invalid');
  if (d.subjectType === 'owner' && d.shareTenant) throw new OrgError('A tenant cannot see an owner\'s papers.', 'invalid');
  if (d.subjectType === 'work_order' && d.shareTenant) throw new OrgError('Share repair papers with the owner only.', 'invalid');
  if (d.subjectType === 'tenant' && d.shareOwner) throw new OrgError('Share a tenant\'s papers through their lease instead.', 'invalid');
  const propertyId = await subjectPropertyTx(tx, d.subjectType, d.subjectId);
  const fileId = await storeFile(tx, tenantId, actor.type === 'user' ? actor.userId : null, file, 'property_document', false);
  const title = d.title || file.filename.replace(/\.[^.]+$/, '').slice(0, 200) || DOCUMENT_KIND_LABELS[d.kind];
  const [row] = await tx.execute<{ id: string }>(sql`insert into property.documents
      (tenant_id, file_id, subject_type, subject_id, property_id, kind, title, share_owner, share_tenant, proof, created_by)
    values (${tenantId}, ${fileId}, ${d.subjectType}, ${d.subjectId}, ${propertyId}, ${d.kind}, ${title}, ${d.shareOwner}, ${d.shareTenant}, ${d.proof}, ${who(actor)}) returning id`);
  await audit(tx, tenantId, actor, { type: 'property_document', id: row!.id }, 'document.uploaded', { subject: d.subjectType, subjectId: d.subjectId, kind: d.kind, title });
  return row!.id;
}

export function uploadDocument(db: Db, tenantId: string, actor: Actor, input: z.input<typeof uploadSchema>, file: UploadedFile) {
  return run(db, tenantId, (tx) => uploadDocumentTx(tx, tenantId, actor, input, file));
}

const editSchema = z.object({ title: z.string().trim().min(1).max(200), kind: z.enum(DOCUMENT_KINDS), shareOwner: z.boolean(), shareTenant: z.boolean() });

/** Rename a document, change its kind, or change who outside the office can see it. */
export function updateDocument(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof editSchema>) {
  return run(db, tenantId, async (tx) => {
    const d = editSchema.parse(input);
    const [cur] = await tx.execute<{ subject_type: DocumentSubject }>(sql`select subject_type from property.documents where id = ${id} and removed_at is null`);
    if (!cur) throw new OrgError('Document not found.', 'not_found');
    await holdCheckTx(tx, id, 'changed');
    if (((cur.subject_type === 'vendor' || cur.subject_type === 'owner_lead' || cur.subject_type === 'application') && (d.shareOwner || d.shareTenant)) || (cur.subject_type === 'owner' && d.shareTenant) || (cur.subject_type === 'tenant' && d.shareOwner)) {
      throw new OrgError('That person cannot be shown this document.', 'invalid');
    }
    await tx.execute(sql`update property.documents set title = ${d.title}, kind = ${d.kind}, share_owner = ${d.shareOwner}, share_tenant = ${d.shareTenant} where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'property_document', id }, 'document.updated', d);
  });
}

/** Said plainly here; the database refuses it too (LEGAL_HOLD, property.document_held covers related records). */
async function holdCheckTx(tx: Tx, id: string, what: 'changed' | 'removed') {
  const [hold] = await tx.execute<{ held: boolean }>(sql`select property.document_held(d.tenant_id, d.subject_type, d.subject_id, d.property_id) as held
    from property.documents d where d.id = ${id} and d.removed_at is null`);
  if (hold?.held) throw new OrgError(`This document is under a legal hold and cannot be ${what} until the hold is released.`, 'conflict');
}

/** Hide a document everywhere. The record and the file are kept. */
export function removeDocument(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    await holdCheckTx(tx, id, 'removed');
    // A photo on a final inspection is part of that record.
    const [insp] = await tx.execute(sql`select 1 from property.inspections i, jsonb_array_elements(i.areas) a
      where i.status = 'final' and a->'photoIds' ? ${id} limit 1`);
    if (insp) throw new OrgError('This photo is part of a final inspection and cannot be removed.', 'conflict');
    // Evidence for an approved checklist step, or for a deposit deduction, stays with that record (QA AM-G-09).
    const [proof] = await tx.execute(sql`select 1 from property.checklists c, jsonb_array_elements(c.items) i
      where c.status = 'approved' and i->>'documentId' = ${id} limit 1`);
    if (proof) throw new OrgError('This document proves a step on an approved checklist and cannot be removed.', 'conflict');
    const [deduction] = await tx.execute(sql`select 1 from property.deposit_dispositions d, jsonb_array_elements(d.lines) l
      where d.status in ('prepared','approved') and l->>'documentId' = ${id} limit 1`);
    if (deduction) throw new OrgError('This document is the evidence for a deposit deduction and cannot be removed.', 'conflict');
    const rows = await tx.execute(sql`update property.documents set removed_at = now(), removed_by = ${who(actor)} where id = ${id} and removed_at is null returning id`);
    if (!rows[0]) throw new OrgError('Document not found.', 'not_found');
    await audit(tx, tenantId, actor, { type: 'property_document', id }, 'document.removed', {});
  });
}

export type DocumentRow = {
  id: string; fileId: string; subjectType: DocumentSubject; subjectId: string; subject: string; propertyId: string | null; property: string | null;
  kind: DocumentKind; title: string; shareOwner: boolean; shareTenant: boolean; proof: boolean; filename: string; mime: string; size: number; at: string; by: string;
};

const DOC_SELECT = sql`
  select d.id, d.file_id as "fileId", d.subject_type as "subjectType", d.subject_id as "subjectId", d.property_id as "propertyId", p.name as property,
    coalesce(case d.subject_type when 'property' then p.name when 'lease' then (select 'Lease ' || l.number from property.leases l where l.id = d.subject_id)
      when 'work_order' then (select w.number || ' ' || w.title from property.work_orders w where w.id = d.subject_id)
      when 'owner_lead' then (select 'Owner lead: ' || o.name from property.owner_leads o where o.id = d.subject_id)
      when 'application' then (select 'Application ' || a.number from property.applications a where a.id = d.subject_id) end,
      (select c.display_name from public.customers c where c.id = d.subject_id), '-') as subject,
    d.kind, d.title, d.share_owner as "shareOwner", d.share_tenant as "shareTenant", d.proof, f.filename, f.mime, f.size_bytes as size,
    d.created_at::text as at,
    coalesce(u.name, case split_part(d.created_by, ':', 1) when 'owner' then 'The owner' when 'lead' then 'Inquiry form' when 'tenant' then 'The tenant' when 'vendor' then 'The vendor' end, d.created_by) as by
  from property.documents d
  join public.files f on f.id = d.file_id and f.tenant_id = d.tenant_id
  left join property.properties p on p.id = d.property_id and p.tenant_id = d.tenant_id
  left join public.users u on u.id = d.created_by`;

/** Documents for the office, newest first: all, or those about one subject, or everything about one property. */
export function listDocuments(db: Db, tenantId: string, filter: { subjectType?: DocumentSubject; subjectId?: string; propertyId?: string } = {}) {
  return run(db, tenantId, async (tx) => Array.from(await tx.execute<DocumentRow>(sql`${DOC_SELECT}
    where d.removed_at is null
      ${filter.subjectType && filter.subjectId ? sql`and d.subject_type = ${filter.subjectType} and d.subject_id = ${filter.subjectId}` : sql``}
      ${filter.propertyId ? sql`and (d.property_id = ${filter.propertyId})` : sql``}
    order by d.created_at desc limit 500`)));
}

/** Titles of the documents on many leases at once, for evidence pickers (one query: QA AC-G-03). */
export function leaseDocumentChoices(db: Db, tenantId: string, leaseIds: string[]) {
  return run(db, tenantId, async (tx) => {
    const out = new Map<string, { id: string; title: string }[]>();
    if (!leaseIds.length) return out;
    const list = await tx.execute<{ id: string; title: string; lease: string }>(sql`select d.id, d.title, d.subject_id as lease from property.documents d
      where d.removed_at is null and d.subject_type = 'lease' and d.subject_id = any(string_to_array(${leaseIds.join(',')}, ',')::uuid[])
      order by d.created_at desc limit 5000`);
    for (const d of list) out.set(d.lease, [...(out.get(d.lease) ?? []), { id: d.id, title: d.title }]);
    return out;
  });
}

/** Documents shared with this owner or tenant. Row-level security decides which. */
export function portalDocuments(db: Db, tenantId: string, kind: PortalKind, partyId: string) {
  return asPortal(db, tenantId, kind, partyId, async (tx) => Array.from(await tx.execute<{ id: string; title: string; kind: DocumentKind; property: string | null; at: string }>(sql`
    select d.id, d.title, d.kind, (select p.name from property.properties p where p.id = d.property_id) as property, d.created_at::text as at
    from property.documents d order by d.created_at desc limit 200`)));
}

/** A shared document's file, for a portal download, or null when this person may not see it. */
export async function portalDocumentFile(db: Db, tenantId: string, kind: PortalKind, partyId: string, documentId: string) {
  const [doc] = await asPortal(db, tenantId, kind, partyId, async (tx) => Array.from(await tx.execute<{ file_id: string }>(sql`select file_id from property.documents where id = ${documentId}`)));
  if (!doc) return null;
  return fileWithBytes(db, tenantId, doc.file_id);
}

/** Tax forms and ID copies: only for people who manage properties, not view-only roles (QA JG-20). */
export const SENSITIVE_KINDS: readonly DocumentKind[] = ['w9', 'id'];

/** A document's file for the office, or null when removed, unknown, or sensitive and `sensitive` is false. */
export async function staffDocumentFile(db: Db, tenantId: string, documentId: string, opts: { sensitive: boolean } = { sensitive: false }) {
  const [doc] = await run(db, tenantId, async (tx) => Array.from(await tx.execute<{ file_id: string; kind: DocumentKind }>(sql`select file_id, kind from property.documents where id = ${documentId} and removed_at is null`)));
  if (!doc || (!opts.sensitive && SENSITIVE_KINDS.includes(doc.kind))) return null;
  return fileWithBytes(db, tenantId, doc.file_id);
}

async function fileWithBytes(db: Db, tenantId: string, fileId: string) {
  const file = await getFile(db, tenantId, fileId);
  if (!file) return null;
  const bytes = await readFileBytes(file);
  return bytes ? { filename: file.filename, mime: file.mime, bytes } : null;
}
