/**
 * Driver documents (C4 KYC). Staff add a document at the counter (or the customer from their link),
 * with its number, dates and photos; a person verifies it against the original. The booking's
 * hand-over requirements (from the rules) are then met by valid, verified documents, and each driver
 * is marked verified once all of theirs are.
 *
 * Privacy: numbers are encrypted (only the last 4 are readable), images are private files served only
 * through openDocumentFile, which checks the document belongs to this workspace and writes an audit row.
 */
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { utcToWallTime } from '@rental/core';
import { decryptSecret, encryptSecret, schema, withTenant, type Db, type Tx } from '@rental/db';
import { type Actor, audit, getFile, OrgError, readFileBytes, storeFile, type UploadedFile } from '@rental/platform';
import { z } from 'zod';
import { ageOn, DOC_LABELS, DOC_KINDS, requirementState, TWO_SIDED, type DocKind, type HeldDoc, type RequirementState } from '../domain/kyc';
import { priceInTx } from './fleet';
import { inputsOf } from './stored-quote';
import { driverDocuments, reservationDrivers, reservations } from './schema';

const CARS = { verticals: 'cars' as const };
const MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'];
const MAX_BYTES = 8 * 1024 * 1024;
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2028-03-31.');

export const documentInput = z.object({
  /** Whose document: a customer (kept for later bookings) or one booking's driver. */
  customerId: z.string().uuid().optional(),
  reservationDriverId: z.string().uuid().optional(),
  kind: z.enum(DOC_KINDS),
  number: z.string().trim().min(3, 'Enter the document number.').max(40),
  issuingCountry: z.string().trim().toUpperCase().length(2, 'Pick the issuing country.').optional(),
  fullName: z.string().trim().max(120).optional(),
  dateOfBirth: ymd.optional(),
  issuedOn: ymd.optional(),
  expiresOn: ymd.optional(),
  /** Staff saw the original and it matches: verified at once. */
  verifiedNow: z.boolean().default(false),
  source: z.enum(['counter', 'link', 'agent']).default('counter'),
});
export type DocumentInput = z.input<typeof documentInput>;

const ctxFor = (tenantId: string) => `kyc:${tenantId}`;

/** What the bytes really are (the browser's type is not trusted: QA JG-13). */
export function sniffMime(b: Uint8Array): string | null {
  const at = (i: number, ...xs: number[]) => xs.every((x, k) => b[i + k] === x);
  const ascii = (i: number, t: string) => [...t].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  if (ascii(4, 'ftyp') && ['heic', 'heix', 'heim', 'heis', 'mif1', 'msf1', 'hevc'].some((t) => ascii(8, t))) return 'image/heic';
  if (ascii(0, '%PDF-')) return 'application/pdf';
  return null;
}

/** A stored file name: no path, only safe characters (QA JG-13). */
export function safeFileName(name: string | undefined, mime: string): string {
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf' }[mime] ?? 'bin';
  const base = (name ?? '').split(/[\\/]/).pop()!.replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 60) || 'document';
  return `${base}.${ext}`;
}

function checkFile(f: UploadedFile | null | undefined, label: string) {
  if (!f) return;
  if (f.bytes.length > MAX_BYTES) throw new OrgError(`${label}: the file must be 8 MB or smaller.`, 'invalid');
  const real = sniffMime(f.bytes);
  if (!real || !MIME.includes(real)) throw new OrgError(`${label}: upload a photo (JPG, PNG, WebP, HEIC) or a PDF.`, 'invalid');
  // Store what the file really is, under a safe name.
  (f as { mime: string }).mime = real;
  (f as { filename: string }).filename = safeFileName(f.filename, real);
}

/** Add a document; an older document of the same kind for the same person is kept but superseded. */
export async function addDriverDocument(db: Db, tenantId: string, actor: Actor, raw: DocumentInput, files: { front?: UploadedFile | null; back?: UploadedFile | null } = {}) {
  const v = documentInput.parse(raw);
  if (!v.customerId && !v.reservationDriverId) throw new OrgError('Say whose document this is.', 'invalid');
  if (v.expiresOn && v.expiresOn < new Date().toISOString().slice(0, 10) && v.verifiedNow) throw new OrgError('This document has expired; it cannot be accepted.', 'invalid');
  checkFile(files.front, 'Front');
  checkFile(files.back, 'Back');
  if (v.source === 'link' && !files.front) throw new OrgError('Add a photo of the document.', 'invalid');
  return withTenant(db, tenantId, async (tx) => {
    // A booking driver who is the booking's customer keeps documents on the customer record.
    let customerId = v.customerId ?? null;
    let driverId = v.reservationDriverId ?? null;
    if (driverId && !customerId) {
      const [d] = await tx.select({ customerId: reservationDrivers.customerId }).from(reservationDrivers).where(eq(reservationDrivers.id, driverId)).limit(1);
      if (!d) throw new OrgError('Driver not found.', 'not_found');
      if (d.customerId) {
        customerId = d.customerId;
        driverId = null;
      }
    }
    const owner = customerId ? eq(driverDocuments.customerId, customerId) : eq(driverDocuments.reservationDriverId, driverId!);
    // A customer on the booking link cannot replace a document the office already verified (QA JG-13).
    if (v.source === 'link') {
      const today = new Date().toISOString().slice(0, 10);
      const [kept] = await tx.select({ id: driverDocuments.id, expiresOn: driverDocuments.expiresOn }).from(driverDocuments)
        .where(and(owner, eq(driverDocuments.kind, v.kind), isNull(driverDocuments.supersededAt), eq(driverDocuments.status, 'verified'))).limit(1);
      if (kept && (!kept.expiresOn || kept.expiresOn >= today)) throw new OrgError('This document is already checked by the rental office. Nothing more is needed.', 'conflict');
    }
    await tx.update(driverDocuments).set({ supersededAt: new Date(), updatedAt: new Date() }).where(and(owner, eq(driverDocuments.kind, v.kind), isNull(driverDocuments.supersededAt)));
    const front = files.front ? await storeFile(tx, tenantId, actor.userId ?? null, files.front, 'kyc', false) : null;
    const back = files.back ? await storeFile(tx, tenantId, actor.userId ?? null, files.back, 'kyc', false) : null;
    const digits = v.number.trim().replace(/\s+/g, ' ');
    const last4 = digits.replace(/[^A-Za-z0-9]/g, '').slice(-4).toUpperCase();
    const [row] = await tx.insert(driverDocuments).values({
      tenantId, customerId, reservationDriverId: driverId, kind: v.kind,
      numberEnc: encryptSecret(digits, undefined, ctxFor(tenantId)), numberLast4: last4,
      issuingCountry: v.issuingCountry ?? null, fullName: v.fullName ?? null, dateOfBirth: v.dateOfBirth ?? null, issuedOn: v.issuedOn ?? null, expiresOn: v.expiresOn ?? null,
      frontFileId: front, backFileId: back, source: v.source, createdByUserId: actor.userId ?? null,
      ...(v.verifiedNow ? { status: 'verified' as const, verifiedByUserId: actor.userId ?? null, verifiedAt: new Date() } : {}),
    }).returning();
    await audit(tx, tenantId, actor, { type: 'cars.driver_document', id: row!.id }, 'kyc.document_added', {
      kind: v.kind, last4, expiresOn: v.expiresOn ?? null, verified: v.verifiedNow, source: v.source, customerId, reservationDriverId: driverId,
    });
    await refreshDriversVerified(tx, { customerId, reservationDriverId: driverId });
    return row!;
  }, CARS);
}

/** A person checked the document against the original (or found a problem). */
export async function decideDriverDocument(db: Db, tenantId: string, actor: Actor, id: string, decision: 'verified' | 'rejected', reason?: string) {
  if (decision === 'rejected' && !reason?.trim()) throw new OrgError('Say why the document is rejected (the customer sees it).', 'invalid');
  return withTenant(db, tenantId, async (tx) => {
    const [d] = await tx.select().from(driverDocuments).where(eq(driverDocuments.id, id)).for('update').limit(1);
    if (!d) throw new OrgError('Document not found.', 'not_found');
    if (d.supersededAt) throw new OrgError('A newer document replaced this one.', 'conflict');
    if (decision === 'verified' && d.expiresOn && d.expiresOn < new Date().toISOString().slice(0, 10)) throw new OrgError('This document has expired; it cannot be verified.', 'invalid');
    const [row] = await tx.update(driverDocuments).set({
      status: decision, verifiedByUserId: actor.userId ?? null, verifiedAt: new Date(), rejectionReason: decision === 'rejected' ? reason!.trim().slice(0, 300) : null, updatedAt: new Date(),
    }).where(eq(driverDocuments.id, id)).returning();
    await audit(tx, tenantId, actor, { type: 'cars.driver_document', id }, `kyc.document_${decision}`, { kind: d.kind, last4: d.numberLast4, reason: reason ?? null });
    await refreshDriversVerified(tx, { customerId: d.customerId, reservationDriverId: d.reservationDriverId });
    return row!;
  }, CARS);
}

export type DriverRequirement = { key: string; label: string; by: 'confirm' | 'handover'; state: RequirementState; docId: string | null };
export type DriverKyc = {
  driverId: string; name: string; role: 'primary' | 'additional'; customerId: string | null; age: number; verified: boolean;
  requirements: DriverRequirement[];
  documents: { id: string; kind: DocKind; label: string; last4: string | null; issuingCountry: string | null; expiresOn: string | null; dateOfBirth: string | null; status: 'pending' | 'verified' | 'rejected'; rejectionReason: string | null; hasFront: boolean; hasBack: boolean; twoSided: boolean; source: string; createdAt: Date }[];
  warnings: string[];
};

async function docsFor(tx: Tx, owners: { customerIds: string[]; driverIds: string[] }) {
  if (!owners.customerIds.length && !owners.driverIds.length) return [];
  return tx.select().from(driverDocuments).where(and(isNull(driverDocuments.supersededAt), or(
    owners.customerIds.length ? inArray(driverDocuments.customerId, owners.customerIds) : sql`false`,
    owners.driverIds.length ? inArray(driverDocuments.reservationDriverId, owners.driverIds) : sql`false`,
  ))).orderBy(asc(driverDocuments.createdAt));
}

/** Requirements per driver for one booking, from the published rules at hand-over. */
export async function kycInTx(tx: Tx, reservationId: string): Promise<DriverKyc[]> {
  const [r] = await tx.select().from(reservations).where(eq(reservations.id, reservationId)).limit(1);
  if (!r) throw new OrgError('Booking not found.', 'not_found');
  const drivers = await tx.select().from(reservationDrivers).where(eq(reservationDrivers.reservationId, reservationId)).orderBy(asc(reservationDrivers.sort));
  const priced = await priceInTx(tx, {
    classId: r.classId, locationId: r.pickupLocationId, pickupAt: r.pickupAt, returnAt: r.returnAt, pickupKind: r.pickupKind, channel: r.channel,
    drivers: drivers.map((d) => ({ age: d.age, primary: d.role === 'primary', resident: d.resident, licenceCountry: d.licenceCountry })), ...inputsOf(r), stage: 'handover',
  });
  const [loc] = await tx.select({ tz: schema.locations.timezone }).from(schema.locations).where(eq(schema.locations.id, r.pickupLocationId)).limit(1);
  const tz = loc?.tz ?? 'UTC';
  const pickup = utcToWallTime(r.pickupAt, tz).date;
  const ret = utcToWallTime(r.returnAt, tz).date;
  const docs = await docsFor(tx, { customerIds: drivers.flatMap((d) => (d.customerId ? [d.customerId] : [])), driverIds: drivers.map((d) => d.id) });
  return drivers.map((d, index) => {
    const mine = docs.filter((x) => (d.customerId && x.customerId === d.customerId) || x.reservationDriverId === d.id);
    const held: HeldDoc[] = mine.map((x) => ({ id: x.id, kind: x.kind, status: x.status, expiresOn: x.expiresOn, createdAt: x.createdAt }));
    const requirements = priced.outcome.requirements
      .filter((q) => q.what === 'document' && q.subject.kind === 'driver' && q.subject.index === index)
      .map((q) => {
        const s = requirementState(q.key, held, pickup, ret);
        return { key: q.key, label: q.label ?? DOC_LABELS[q.key as DocKind] ?? q.key, by: q.by as 'confirm' | 'handover', state: s.state, docId: s.doc?.id ?? null };
      });
    const warnings: string[] = [];
    for (const x of mine) {
      if (x.dateOfBirth && Math.abs(ageOn(x.dateOfBirth, pickup) - d.age) >= 1) warnings.push(`${DOC_LABELS[x.kind]} says ${ageOn(x.dateOfBirth, pickup)} years old; the booking says ${d.age}. Re-price if the age changes a fee or a rule.`);
      if (x.fullName && d.fullName && !namesMatch(x.fullName, d.fullName)) warnings.push(`${DOC_LABELS[x.kind]} name "${x.fullName}" does not match the driver "${d.fullName}".`);
    }
    return {
      driverId: d.id, name: d.fullName, role: d.role, customerId: d.customerId, age: d.age, verified: d.verified, requirements, warnings,
      documents: mine.map((x) => ({
        id: x.id, kind: x.kind, label: DOC_LABELS[x.kind], last4: x.numberLast4, issuingCountry: x.issuingCountry, expiresOn: x.expiresOn, dateOfBirth: x.dateOfBirth, status: x.status,
        rejectionReason: x.rejectionReason, hasFront: !!x.frontFileId, hasBack: !!x.backFileId, twoSided: TWO_SIDED.has(x.kind), source: x.source, createdAt: x.createdAt,
      })),
    };
  });
}

export function bookingKyc(db: Db, tenantId: string, reservationId: string) {
  return withTenant(db, tenantId, (tx) => kycInTx(tx, reservationId), CARS);
}

function namesMatch(a: string, b: string) {
  const words = (s: string) => new Set(s.toLowerCase().normalize('NFKD').replace(/[^a-z\s]/g, '').split(/\s+/).filter((w) => w.length > 1));
  const wa = words(a);
  return [...words(b)].some((w) => wa.has(w));
}

/** Mark one booking's drivers verified when all their document requirements are met (after hold or change). */
export async function refreshBookingDrivers(tx: Tx, reservationId: string) {
  for (const d of await kycInTx(tx, reservationId)) {
    const ok = d.requirements.every((q) => q.state === 'verified');
    if (ok !== d.verified) await tx.update(reservationDrivers).set({ verified: ok }).where(eq(reservationDrivers.id, d.driverId));
  }
}

/** After a document changes: mark each affected booking driver verified when all their requirements are met. */
async function refreshDriversVerified(tx: Tx, owner: { customerId: string | null; reservationDriverId: string | null }) {
  const rows = await tx
    .select({ reservationId: reservationDrivers.reservationId })
    .from(reservationDrivers)
    .innerJoin(reservations, and(eq(reservations.tenantId, reservationDrivers.tenantId), eq(reservations.id, reservationDrivers.reservationId)))
    .where(and(
      owner.customerId ? eq(reservationDrivers.customerId, owner.customerId) : eq(reservationDrivers.id, owner.reservationDriverId!),
      inArray(reservations.status, ['held', 'pending_approval', 'confirmed', 'ready']),
    ));
  for (const reservationId of new Set(rows.map((r) => r.reservationId))) await refreshBookingDrivers(tx, reservationId);
}

/** Staff open a document photo: checked, logged, then the bytes. */
export async function openDocumentFile(db: Db, tenantId: string, actor: Actor, documentId: string, side: 'front' | 'back') {
  const doc = await withTenant(db, tenantId, async (tx) => {
    const [d] = await tx.select().from(driverDocuments).where(eq(driverDocuments.id, documentId)).limit(1);
    if (!d) return null;
    await audit(tx, tenantId, actor, { type: 'cars.driver_document', id: documentId }, 'kyc.document_viewed', { kind: d.kind, side });
    return d;
  }, CARS);
  const fileId = doc ? (side === 'front' ? doc.frontFileId : doc.backFileId) : null;
  if (!fileId) return null;
  const file = await getFile(db, tenantId, fileId);
  if (!file) return null;
  const bytes = await readFileBytes(file);
  return bytes ? { bytes, mime: file.mime, filename: file.filename } : null;
}

/** The full number, for someone allowed to see it (logged). */
export async function revealDocumentNumber(db: Db, tenantId: string, actor: Actor, documentId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [d] = await tx.select().from(driverDocuments).where(eq(driverDocuments.id, documentId)).limit(1);
    if (!d?.numberEnc) throw new OrgError('Document not found.', 'not_found');
    await audit(tx, tenantId, actor, { type: 'cars.driver_document', id: documentId }, 'kyc.number_revealed', { kind: d.kind });
    return decryptSecret(d.numberEnc, undefined, ctxFor(tenantId));
  }, CARS);
}
